import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies, hmrcConnections, vatLiabilities, vatPayments } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { HmrcApiError, hmrcFetch } from "@/lib/hmrc/client";
import { hmrcConnectEnabled, hmrcEnvironment, type HmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { syncVatObligations, vrnFromVatNumber, type VatObligationsSyncResult } from "@/lib/hmrc/vat-obligations";
import { syncFiledVatReturns } from "@/lib/hmrc/vat-filed-returns";
import { addDays } from "@/lib/ledger/corporation-tax";
import {
  MATCH_DAYS_AFTER,
  MATCH_DAYS_BEFORE,
  matchVatPaymentsToBank,
  poundsToPence,
  type MatchedVatPayment,
  type StoredVatLiability,
} from "@/lib/vat-return/hmrc-account";

/**
 * VAT liabilities and payments from HMRC (roadmap item 18, PR 5): what HMRC
 * says the company owes, and the payments it has received. Stored so Safe to
 * pay, the forecast and the VAT returns page can use them without calling HMRC.
 */

/** HMRC allows at most 365 days between `from` and `to`, and `to` can't be in the future. */
const LOOKBACK_DAYS = 364;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const liabilitySchema = z.object({
  taxPeriod: z.object({ from: isoDate, to: isoDate }).optional(),
  type: z.string().min(1).max(200),
  originalAmount: z.number(),
  outstandingAmount: z.number().optional(),
  due: isoDate.optional(),
});
const liabilitiesSchema = z.object({ liabilities: z.array(liabilitySchema) });

const paymentSchema = z.object({ amount: z.number(), received: isoDate.optional() });
const paymentsSchema = z.object({ payments: z.array(paymentSchema) });

export type HmrcVatLiability = z.infer<typeof liabilitySchema>;
export type HmrcVatPayment = z.infer<typeof paymentSchema>;

interface CallParams {
  vrn: string;
  from: string;
  to: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  testScenario?: string;
}
type CallOptions = { fetchImpl?: typeof fetch; now?: Date };

async function getList(
  companyId: string,
  resource: "liabilities" | "payments",
  params: CallParams,
  options: CallOptions,
): Promise<unknown> {
  try {
    return await hmrcFetch(
      companyId,
      {
        path: `/organisations/vat/${params.vrn}/${resource}`,
        query: { from: params.from, to: params.to },
        fraud: params.fraud,
        actorUserId: params.actorUserId,
        testScenario: params.testScenario,
      },
      options,
    );
  } catch (e) {
    // HMRC answers 404 when there is nothing in the range.
    if (e instanceof HmrcApiError && e.status === 404 && e.code === "NOT_FOUND") return { [resource]: [] };
    throw e;
  }
}

/** HMRC's VAT liabilities for one VAT number between two dates. */
export async function fetchVatLiabilities(
  companyId: string,
  params: CallParams,
  options: CallOptions = {},
): Promise<HmrcVatLiability[]> {
  const parsed = liabilitiesSchema.safeParse(await getList(companyId, "liabilities", params, options));
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent VAT liabilities Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.liabilities;
}

/** The VAT payments HMRC received from one VAT number between two dates. */
export async function fetchVatPayments(
  companyId: string,
  params: CallParams,
  options: CallOptions = {},
): Promise<HmrcVatPayment[]> {
  const parsed = paymentsSchema.safeParse(await getList(companyId, "payments", params, options));
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent VAT payments Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.payments;
}

export type VatAccountSyncResult =
  | { ok: true; liabilities: number; payments: number; from: string; to: string }
  | { ok: false; reason: "not_vat_registered" | "no_vat_number" };

interface SyncParams {
  companyId: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}

/**
 * Fetch the company's VAT liabilities and payments for the last year from
 * HMRC and store them in place of what was there. HMRC gives them no ids, so
 * a full replace is the only way to drop ones it no longer lists.
 */
export async function syncVatAccount(params: SyncParams): Promise<VatAccountSyncResult> {
  const { companyId } = params;
  const now = params.now ?? new Date();
  const db = getDb();
  const [company] = await db
    .select({ vatRegistered: companies.vatRegistered, vatNumber: companies.vatNumber })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!company?.vatRegistered) return { ok: false, reason: "not_vat_registered" };
  const vrn = vrnFromVatNumber(company.vatNumber);
  if (!vrn) return { ok: false, reason: "no_vat_number" };

  const to = todayIsoDate(now);
  const from = addDays(to, -LOOKBACK_DAYS);
  const call: CallParams = {
    vrn,
    from,
    to,
    fraud: params.fraud,
    actorUserId: params.actorUserId,
    testScenario: params.testScenario,
  };
  const options = { fetchImpl: params.fetchImpl, now };
  // One after the other: HMRC rate limits per application, and both are small.
  const liabilities = await fetchVatLiabilities(companyId, call, options);
  const payments = await fetchVatPayments(companyId, call, options);
  const environment = hmrcEnvironment();

  await db.transaction(async (tx) => {
    await tx
      .delete(vatLiabilities)
      .where(and(eq(vatLiabilities.companyId, companyId), eq(vatLiabilities.environment, environment)));
    await tx
      .delete(vatPayments)
      .where(and(eq(vatPayments.companyId, companyId), eq(vatPayments.environment, environment)));
    if (liabilities.length) {
      await tx.insert(vatLiabilities).values(
        liabilities.map((l) => ({
          companyId,
          environment,
          type: l.type,
          periodStart: l.taxPeriod?.from ?? null,
          periodEnd: l.taxPeriod?.to ?? null,
          originalAmountPence: poundsToPence(l.originalAmount),
          outstandingAmountPence: l.outstandingAmount === undefined ? null : poundsToPence(l.outstandingAmount),
          dueDate: l.due ?? null,
          syncedAt: now,
        })),
      );
    }
    if (payments.length) {
      await tx.insert(vatPayments).values(
        payments.map((p) => ({
          companyId,
          environment,
          amountPence: poundsToPence(p.amount),
          receivedOn: p.received ?? null,
          syncedAt: now,
        })),
      );
    }
    await tx
      .update(hmrcConnections)
      .set({ vatAccountSyncedAt: now })
      .where(
        and(
          eq(hmrcConnections.companyId, companyId),
          eq(hmrcConnections.environment, environment),
          isNull(hmrcConnections.revokedAt),
        ),
      );
  });

  return { ok: true, liabilities: liabilities.length, payments: payments.length, from, to };
}

/**
 * Everything Alfa checks with HMRC for VAT: the periods, HMRC's copy of any
 * newly filed return, then what's owed and paid. The periods are stored
 * before the later calls, so they still show if one fails, and the error
 * still reaches the caller. A filed return HMRC can't give back now is
 * fetched on a later sync.
 */
export async function syncVatFromHmrc(params: SyncParams): Promise<VatObligationsSyncResult> {
  const result = await syncVatObligations(params);
  if (!result.ok) return result;
  await syncFiledVatReturns(params);
  await syncVatAccount(params);
  return result;
}

export interface StoredVatAccount {
  syncedAt: Date;
  liabilities: StoredVatLiability[];
  payments: MatchedVatPayment[];
}

/**
 * What HMRC last said the company owes and has paid, with each payment paired
 * to its bank row where Alfa can find it. Null when HMRC isn't set up here,
 * the company isn't connected, or no sync has run over the current connection,
 * so callers keep using their own estimates.
 */
export async function getStoredVatAccount(
  companyId: string,
  environment?: HmrcEnvironment,
): Promise<StoredVatAccount | null> {
  if (!hmrcConnectEnabled()) return null;
  const env = environment ?? hmrcEnvironment();
  const db = getDb();
  const [connection] = await db
    .select({ syncedAt: hmrcConnections.vatAccountSyncedAt })
    .from(hmrcConnections)
    .where(
      and(
        eq(hmrcConnections.companyId, companyId),
        eq(hmrcConnections.environment, env),
        isNull(hmrcConnections.revokedAt),
        isNotNull(hmrcConnections.vatAccountSyncedAt),
      ),
    )
    .limit(1);
  if (!connection?.syncedAt) return null;

  const [liabilities, payments] = await Promise.all([
    db
      .select({
        type: vatLiabilities.type,
        periodStart: vatLiabilities.periodStart,
        periodEnd: vatLiabilities.periodEnd,
        originalAmountPence: vatLiabilities.originalAmountPence,
        outstandingAmountPence: vatLiabilities.outstandingAmountPence,
        dueDate: vatLiabilities.dueDate,
      })
      .from(vatLiabilities)
      .where(and(eq(vatLiabilities.companyId, companyId), eq(vatLiabilities.environment, env)))
      .orderBy(vatLiabilities.dueDate),
    db
      .select({ id: vatPayments.id, amountPence: vatPayments.amountPence, receivedOn: vatPayments.receivedOn })
      .from(vatPayments)
      .where(and(eq(vatPayments.companyId, companyId), eq(vatPayments.environment, env)))
      .orderBy(vatPayments.receivedOn),
  ]);

  return {
    syncedAt: connection.syncedAt,
    liabilities,
    payments: matchVatPaymentsToBank(payments, await bankDebitsFor(companyId, payments)),
  };
}

/** The company's bank debits that could pay one of these HMRC payments. */
async function bankDebitsFor(companyId: string, payments: { amountPence: number; receivedOn: string | null }[]) {
  const dated = payments.filter((p) => p.receivedOn && p.amountPence > 0);
  if (dated.length === 0) return [];
  const days = dated.map((p) => p.receivedOn!).sort();
  const rows = await getDb()
    .select({
      id: bankTransactions.id,
      bookedAt: bankTransactions.bookedAt,
      amountPence: bankTransactions.amountPence,
      description: bankTransactions.description,
      counterparty: bankTransactions.counterparty,
      reference: bankTransactions.reference,
    })
    .from(bankTransactions)
    .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
    .where(
      and(
        eq(bankAccounts.companyId, companyId),
        inArray(
          bankTransactions.amountPence,
          [...new Set(dated.map((p) => -p.amountPence))],
        ),
        gte(bankTransactions.bookedAt, addDays(days[0]!, -MATCH_DAYS_BEFORE)),
        lte(bankTransactions.bookedAt, addDays(days.at(-1)!, MATCH_DAYS_AFTER)),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    bookedAt: r.bookedAt,
    amountPence: r.amountPence,
    description: r.counterparty || r.description || r.reference || "Bank payment",
  }));
}
