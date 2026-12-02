import "server-only";
import { and, eq, gte, isNotNull, isNull, lte, notInArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { companies, hmrcConnections, vatObligations } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { HmrcApiError, hmrcFetch } from "@/lib/hmrc/client";
import { hmrcConnectEnabled, hmrcEnvironment, type HmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { addDays } from "@/lib/ledger/corporation-tax";
import { normalizeUkVatNumber } from "@/lib/vat";

/**
 * VAT obligations from HMRC (roadmap item 18, PR 1): the return periods HMRC
 * expects, with their due dates and whether each has been filed. Stored so
 * Deadlines and the VAT return pages can read them without calling HMRC.
 */

/** HMRC allows at most 366 days between `from` and `to`. */
const LOOKBACK_DAYS = 300;
const LOOKAHEAD_DAYS = 65;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const obligationSchema = z.object({
  periodKey: z.string().min(1).max(16),
  start: isoDate,
  end: isoDate,
  due: isoDate,
  status: z.enum(["O", "F"]),
  received: isoDate.optional(),
});

const responseSchema = z.object({ obligations: z.array(obligationSchema) });

export type HmrcVatObligation = z.infer<typeof obligationSchema>;

export interface StoredVatObligation {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: "open" | "fulfilled";
  receivedOn: string | null;
}

/**
 * The 9 digit VAT registration number HMRC's APIs take, from the number as
 * stored in Settings ("GB123456789", or a 12 digit branch number). Null for
 * numbers MTD doesn't cover, such as government departments.
 */
export function vrnFromVatNumber(vatNumber: string | null): string | null {
  if (!vatNumber) return null;
  const normalized = normalizeUkVatNumber(vatNumber);
  const match = /^GB(\d{9})(\d{3})?$/.exec(normalized);
  return match ? match[1] : null;
}

/** HMRC's obligations for one VAT number between two dates. */
export async function fetchVatObligations(
  companyId: string,
  params: {
    vrn: string;
    from: string;
    to: string;
    fraud: HmrcFraudContext;
    actorUserId: string | null;
    testScenario?: string;
  },
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<HmrcVatObligation[]> {
  let body: unknown;
  try {
    body = await hmrcFetch(
      companyId,
      {
        path: `/organisations/vat/${params.vrn}/obligations`,
        query: { from: params.from, to: params.to },
        fraud: params.fraud,
        actorUserId: params.actorUserId,
        testScenario: params.testScenario,
      },
      options,
    );
  } catch (e) {
    // HMRC answers 404 when there are no obligations in the range.
    if (e instanceof HmrcApiError && e.status === 404 && e.code === "NOT_FOUND") return [];
    throw e;
  }
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent VAT obligations Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.obligations;
}

export type VatObligationsSyncResult =
  | { ok: true; count: number; from: string; to: string }
  | { ok: false; reason: "not_vat_registered" | "no_vat_number" };

/**
 * Fetch the company's VAT obligations from HMRC and store them. Periods in
 * the range that HMRC no longer lists are removed, and the connection records
 * when it last synced, so Deadlines knows to trust the stored periods.
 */
export async function syncVatObligations(params: {
  companyId: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<VatObligationsSyncResult> {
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

  const today = todayIsoDate(now);
  const from = addDays(today, -LOOKBACK_DAYS);
  const to = addDays(today, LOOKAHEAD_DAYS);
  const obligations = await fetchVatObligations(
    companyId,
    { vrn, from, to, fraud: params.fraud, actorUserId: params.actorUserId, testScenario: params.testScenario },
    { fetchImpl: params.fetchImpl, now },
  );
  const environment = hmrcEnvironment();

  await db.transaction(async (tx) => {
    for (const o of obligations) {
      const values = {
        periodStart: o.start,
        periodEnd: o.end,
        dueDate: o.due,
        status: o.status === "F" ? ("fulfilled" as const) : ("open" as const),
        receivedOn: o.received ?? null,
        syncedAt: now,
      };
      await tx
        .insert(vatObligations)
        .values({ companyId, environment, periodKey: o.periodKey, ...values })
        .onConflictDoUpdate({
          target: [vatObligations.companyId, vatObligations.environment, vatObligations.periodKey],
          set: values,
        });
    }
    // Periods inside the range HMRC no longer lists (cancelled or replaced).
    const keys = obligations.map((o) => o.periodKey);
    await tx
      .delete(vatObligations)
      .where(
        and(
          eq(vatObligations.companyId, companyId),
          eq(vatObligations.environment, environment),
          gte(vatObligations.periodEnd, from),
          lte(vatObligations.periodStart, to),
          keys.length ? notInArray(vatObligations.periodKey, keys) : undefined,
        ),
      );
    await tx
      .update(hmrcConnections)
      .set({ vatObligationsSyncedAt: now })
      .where(
        and(
          eq(hmrcConnections.companyId, companyId),
          eq(hmrcConnections.environment, environment),
          isNull(hmrcConnections.revokedAt),
        ),
      );
  });

  return { ok: true, count: obligations.length, from, to };
}

/**
 * The stored obligations, or null when Deadlines should keep working them out
 * itself: HMRC isn't set up here, the company isn't connected, or no sync has
 * run over the current connection yet.
 */
export async function getStoredVatObligations(
  companyId: string,
  environment?: HmrcEnvironment,
): Promise<{ obligations: StoredVatObligation[]; syncedAt: Date } | null> {
  if (!hmrcConnectEnabled()) return null;
  const env = environment ?? hmrcEnvironment();
  const db = getDb();
  const [connection] = await db
    .select({ syncedAt: hmrcConnections.vatObligationsSyncedAt })
    .from(hmrcConnections)
    .where(
      and(
        eq(hmrcConnections.companyId, companyId),
        eq(hmrcConnections.environment, env),
        isNull(hmrcConnections.revokedAt),
        isNotNull(hmrcConnections.vatObligationsSyncedAt),
      ),
    )
    .limit(1);
  if (!connection?.syncedAt) return null;
  const rows = await db
    .select({
      periodKey: vatObligations.periodKey,
      periodStart: vatObligations.periodStart,
      periodEnd: vatObligations.periodEnd,
      dueDate: vatObligations.dueDate,
      status: vatObligations.status,
      receivedOn: vatObligations.receivedOn,
    })
    .from(vatObligations)
    .where(and(eq(vatObligations.companyId, companyId), eq(vatObligations.environment, env)))
    .orderBy(vatObligations.dueDate);
  return { obligations: rows, syncedAt: connection.syncedAt };
}

/** Companies with an active connection here that are VAT registered, for the daily sync. */
export async function companiesToSyncVatObligations(environment: HmrcEnvironment = hmrcEnvironment()) {
  const rows = await getDb()
    .select({ companyId: hmrcConnections.companyId })
    .from(hmrcConnections)
    .innerJoin(companies, eq(companies.id, hmrcConnections.companyId))
    .where(
      and(
        eq(hmrcConnections.environment, environment),
        isNull(hmrcConnections.revokedAt),
        eq(companies.vatRegistered, true),
        // A demo company's connection is a stand-in with no tokens.
        eq(companies.isDemo, false),
      ),
    );
  return rows.map((r) => r.companyId);
}
