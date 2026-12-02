import "server-only";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { companies, hmrcConnections, itsaBusinesses, itsaObligations } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { HmrcApiError, hmrcFetch } from "@/lib/hmrc/client";
import { HMRC_ITSA_SCOPES, hmrcEnvironment, hmrcItsaEnabled, type HmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { BUSINESS_ID_PATTERN, isValidNino, normaliseNino } from "@/lib/income-tax/mtd";
import { ninoNeedsReseal, openNino, sealNino } from "@/lib/income-tax/settings";
import { addDays } from "@/lib/ledger/corporation-tax";

/**
 * Making Tax Digital for Income Tax from HMRC (roadmap item 19, PR 1): the
 * sole trader's income sources from the Business Details API, and the
 * quarterly updates and final declarations HMRC expects from the Obligations
 * API. Stored so Deadlines and the Income Tax page don't call HMRC.
 */

/** HMRC allows at most 366 days between fromDate and toDate. */
const LOOKBACK_DAYS = 180;
const LOOKAHEAD_DAYS = 186;

/** Where to sign up, for someone HMRC says isn't signed up yet. */
export const MTD_ITSA_SIGN_UP_URL =
  "https://www.gov.uk/guidance/sign-up-your-business-for-making-tax-digital-for-income-tax";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const businessId = z.string().regex(BUSINESS_ID_PATTERN);

const businessSchema = z.object({
  typeOfBusiness: z.enum(["self-employment", "uk-property", "foreign-property", "property-unspecified"]),
  businessId,
  tradingName: z.string().max(105).optional(),
  tradingType: z.string().max(35).optional(),
});
const businessesResponse = z.object({ listOfBusinesses: z.array(businessSchema) });

const obligationDetail = z.object({
  periodStartDate: isoDate,
  periodEndDate: isoDate,
  dueDate: isoDate,
  status: z.enum(["open", "fulfilled"]),
  receivedDate: isoDate.optional(),
});
const periodicResponse = z.object({
  obligations: z.array(
    z.object({
      typeOfBusiness: z.string(),
      businessId,
      obligationDetails: z.array(obligationDetail),
    }),
  ),
});
const finalDeclarationResponse = z.object({ obligations: z.array(obligationDetail) });

export type HmrcItsaBusiness = z.infer<typeof businessSchema>;
export type HmrcItsaObligation = z.infer<typeof obligationDetail>;

interface CallParams {
  nino: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  testScenario?: string;
}
type CallOptions = { fetchImpl?: typeof fetch; now?: Date };

/** HMRC answers 404 with one of these when there's simply nothing to list. */
const NOTHING_FOUND = new Set(["NOT_FOUND", "MATCHING_RESOURCE_NOT_FOUND", "NO_OBLIGATIONS_FOUND"]);

async function getOrNothing(
  companyId: string,
  request: Parameters<typeof hmrcFetch>[1],
  options: CallOptions,
): Promise<unknown | undefined> {
  try {
    return await hmrcFetch(companyId, request, options);
  } catch (e) {
    if (e instanceof HmrcApiError && e.status === 404 && (!e.code || NOTHING_FOUND.has(e.code))) return undefined;
    throw e;
  }
}

/** The person's income sources HMRC knows about. */
export async function fetchItsaBusinesses(
  companyId: string,
  params: CallParams,
  options: CallOptions = {},
): Promise<HmrcItsaBusiness[]> {
  const body = await getOrNothing(
    companyId,
    {
      path: `/individuals/business/details/${params.nino}/list`,
      auditPath: "/individuals/business/details/{nino}/list",
      apiVersion: "2.0",
      fraud: params.fraud,
      actorUserId: params.actorUserId,
      testScenario: params.testScenario,
    },
    options,
  );
  if (body === undefined) return [];
  const parsed = businessesResponse.safeParse(body);
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent business details Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.listOfBusinesses;
}

/** The quarterly updates HMRC expects for one self-employment between two dates. */
export async function fetchItsaQuarterlyObligations(
  companyId: string,
  params: CallParams & { businessId: string; from: string; to: string },
  options: CallOptions = {},
): Promise<HmrcItsaObligation[]> {
  const body = await getOrNothing(
    companyId,
    {
      path: `/obligations/details/${params.nino}/income-and-expenditure`,
      auditPath: "/obligations/details/{nino}/income-and-expenditure",
      query: {
        typeOfBusiness: "self-employment",
        businessId: params.businessId,
        fromDate: params.from,
        toDate: params.to,
      },
      apiVersion: "3.0",
      fraud: params.fraud,
      actorUserId: params.actorUserId,
      testScenario: params.testScenario,
    },
    options,
  );
  if (body === undefined) return [];
  const parsed = periodicResponse.safeParse(body);
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent Income Tax obligations Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.obligations
    .filter((o) => o.businessId === params.businessId)
    .flatMap((o) => o.obligationDetails);
}

/** Final declarations, for the last four tax years and this one. */
export async function fetchItsaFinalDeclarationObligations(
  companyId: string,
  params: CallParams,
  options: CallOptions = {},
): Promise<HmrcItsaObligation[]> {
  const body = await getOrNothing(
    companyId,
    {
      path: `/obligations/details/${params.nino}/crystallisation`,
      auditPath: "/obligations/details/{nino}/crystallisation",
      apiVersion: "3.0",
      fraud: params.fraud,
      actorUserId: params.actorUserId,
      testScenario: params.testScenario,
    },
    options,
  );
  if (body === undefined) return [];
  const parsed = finalDeclarationResponse.safeParse(body);
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent final declaration obligations Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return parsed.data.obligations;
}

export type ItsaSyncResult =
  | {
      ok: true;
      businesses: number;
      quarterly: number;
      finalDeclarations: number;
      /** Several self-employments and none picked yet, so quarterly updates weren't fetched. */
      needsBusinessChoice: boolean;
    }
  | { ok: false; reason: ItsaSyncSkip };

export type ItsaSyncSkip =
  | "itsa_disabled"
  | "not_sole_trader"
  | "no_nino"
  | "nino_changed"
  | "business_changed"
  | "missing_scopes"
  | "not_connected";

export const ITSA_SKIP_MESSAGES: Record<ItsaSyncSkip, string> = {
  itsa_disabled: "Income Tax through HMRC isn't switched on in Alfa yet.",
  not_sole_trader: "Making Tax Digital for Income Tax is for sole traders.",
  no_nino: "Add your National Insurance number on the Income Tax page first.",
  nino_changed: "The National Insurance number changed while Alfa was checking. Check with HMRC again.",
  business_changed: "The business for these books changed while Alfa was checking. Check with HMRC again.",
  missing_scopes: "Connect to HMRC again so Alfa can see your Income Tax.",
  not_connected: "Connect this business to HMRC first.",
};

/** Why HMRC refused, in words for the owner. */
export function itsaErrorMessage(e: HmrcApiError): string {
  if (e.code === "CLIENT_OR_AGENT_NOT_AUTHORISED") {
    return "HMRC says this National Insurance number isn't signed up for Making Tax Digital for Income Tax, or isn't the one for the HMRC account that connected.";
  }
  if (e.code === "FORMAT_NINO") return "HMRC doesn't recognise the National Insurance number in Settings.";
  if (e.code === "RULE_INSOLVENT_TRADER") return "HMRC's records show this business as insolvent.";
  return `HMRC said: ${e.message}`;
}

type SyncParams = {
  companyId: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
};

/**
 * Fetch the sole trader's income sources and Income Tax obligations from HMRC
 * and store them in place of the last ones. With one self-employment it is
 * linked to these books; with several, the owner picks one and quarterly
 * updates are fetched for it from then on.
 */
export async function syncItsaFromHmrc(params: SyncParams): Promise<ItsaSyncResult> {
  const { companyId } = params;
  const now = params.now ?? new Date();
  if (!hmrcItsaEnabled()) return { ok: false, reason: "itsa_disabled" };
  const db = getDb();
  const environment = hmrcEnvironment();
  const [company] = await db
    .select({ entityType: companies.entityType, nino: companies.nino })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (company?.entityType !== "sole_trader") return { ok: false, reason: "not_sole_trader" };
  const nino = openNino(company.nino);
  if (!nino || !isValidNino(nino)) return { ok: false, reason: "no_nino" };
  const [connection] = await db
    .select({ scopes: hmrcConnections.scopes })
    .from(hmrcConnections)
    .where(
      and(
        eq(hmrcConnections.companyId, companyId),
        eq(hmrcConnections.environment, environment),
        isNull(hmrcConnections.revokedAt),
      ),
    )
    .limit(1);
  if (!connection) return { ok: false, reason: "not_connected" };
  const granted = connection.scopes.split(" ");
  if (!HMRC_ITSA_SCOPES.every((s) => granted.includes(s))) return { ok: false, reason: "missing_scopes" };

  const call: CallParams = {
    nino: normaliseNino(nino),
    fraud: params.fraud,
    actorUserId: params.actorUserId,
    testScenario: params.testScenario,
  };
  const options = { fetchImpl: params.fetchImpl, now };
  const businesses = await fetchItsaBusinesses(companyId, call, options);

  // Keep the owner's choice while HMRC still lists it; one self-employment links itself.
  const selfEmployments = businesses.filter((b) => b.typeOfBusiness === "self-employment");
  const chooseLinked = (previousId: string | undefined) =>
    selfEmployments.find((b) => b.businessId === previousId)?.businessId ??
    (selfEmployments.length === 1 ? selfEmployments[0]!.businessId : null);
  const linkedNow = async (q: Pick<typeof db, "select">) => {
    const [previous] = await q
      .select({ businessId: itsaBusinesses.businessId })
      .from(itsaBusinesses)
      .where(
        and(
          eq(itsaBusinesses.companyId, companyId),
          eq(itsaBusinesses.environment, environment),
          eq(itsaBusinesses.linked, true),
        ),
      )
      .limit(1);
    return chooseLinked(previous?.businessId);
  };
  const linkedId = await linkedNow(db);

  const today = todayIsoDate(now);
  const quarterly = linkedId
    ? await fetchItsaQuarterlyObligations(
        companyId,
        { ...call, businessId: linkedId, from: addDays(today, -LOOKBACK_DAYS), to: addDays(today, LOOKAHEAD_DAYS) },
        options,
      )
    : [];
  const finalDeclarations = await fetchItsaFinalDeclarationObligations(companyId, call, options);

  const written = await db.transaction(async (tx) => {
    // The number may have changed while HMRC answered: what came back is for
    // the old one, so it mustn't be stored against the new one.
    const [current] = await tx
      .select({ nino: companies.nino })
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1)
      .for("update");
    const currentNino = openNino(current?.nino);
    if (!currentNino || normaliseNino(currentNino) !== call.nino) return "nino_changed" as const;
    // Likewise the owner may have picked another business: the quarterly
    // updates fetched are for the one chosen before. (linkItsaBusiness takes
    // the same lock, so the choice can't change between here and the write.)
    if ((await linkedNow(tx)) !== linkedId) return "business_changed" as const;
    // Keep the number sealed with the current key, so an old key can be retired.
    if (current?.nino && ninoNeedsReseal(current.nino)) {
      await tx.update(companies).set({ nino: sealNino(currentNino) }).where(eq(companies.id, companyId));
    }
    await tx
      .delete(itsaBusinesses)
      .where(and(eq(itsaBusinesses.companyId, companyId), eq(itsaBusinesses.environment, environment)));
    if (businesses.length) {
      await tx.insert(itsaBusinesses).values(
        businesses.map((b) => ({
          companyId,
          environment,
          businessId: b.businessId,
          typeOfBusiness: b.typeOfBusiness,
          tradingName: b.tradingName ?? null,
          tradingType: b.tradingType ?? null,
          linked: b.businessId === linkedId,
          syncedAt: now,
        })),
      );
    }
    await tx
      .delete(itsaObligations)
      .where(and(eq(itsaObligations.companyId, companyId), eq(itsaObligations.environment, environment)));
    const rows = [
      ...quarterly.map((o) => ({ kind: "quarterly" as const, businessId: linkedId, o })),
      ...finalDeclarations.map((o) => ({ kind: "final_declaration" as const, businessId: null, o })),
    ];
    if (rows.length) {
      await tx.insert(itsaObligations).values(
        rows.map(({ kind, businessId: id, o }) => ({
          companyId,
          environment,
          kind,
          businessId: id,
          periodStart: o.periodStartDate,
          periodEnd: o.periodEndDate,
          dueDate: o.dueDate,
          status: o.status,
          receivedOn: o.receivedDate ?? null,
          syncedAt: now,
        })),
      );
    }
    await tx
      .update(hmrcConnections)
      .set({ itsaSyncedAt: now })
      .where(
        and(
          eq(hmrcConnections.companyId, companyId),
          eq(hmrcConnections.environment, environment),
          isNull(hmrcConnections.revokedAt),
        ),
      );
    return null;
  });
  if (written) return { ok: false, reason: written };

  return {
    ok: true,
    businesses: businesses.length,
    quarterly: quarterly.length,
    finalDeclarations: finalDeclarations.length,
    needsBusinessChoice: !linkedId && selfEmployments.length > 1,
  };
}

/**
 * Link one of the stored self-employments to these books, in place of any
 * other. False when HMRC hasn't listed it as one of the person's
 * self-employments.
 */
export async function linkItsaBusiness(companyId: string, businessId: string): Promise<boolean> {
  const environment = hmrcEnvironment();
  return getDb().transaction(async (tx) => {
    // The same lock the sync takes before it writes, so a sync can't store the
    // old choice over this one.
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1).for("update");
    const [target] = await tx
      .select({ id: itsaBusinesses.id })
      .from(itsaBusinesses)
      .where(
        and(
          eq(itsaBusinesses.companyId, companyId),
          eq(itsaBusinesses.environment, environment),
          eq(itsaBusinesses.businessId, businessId),
          eq(itsaBusinesses.typeOfBusiness, "self-employment"),
        ),
      )
      .limit(1);
    if (!target) return false;
    await tx
      .update(itsaBusinesses)
      .set({ linked: false })
      .where(
        and(
          eq(itsaBusinesses.companyId, companyId),
          eq(itsaBusinesses.environment, environment),
          eq(itsaBusinesses.linked, true),
        ),
      );
    await tx
      .update(itsaBusinesses)
      .set({ linked: true })
      .where(and(eq(itsaBusinesses.id, target.id), eq(itsaBusinesses.companyId, companyId)));
    return true;
  });
}

export interface StoredItsaObligation {
  kind: "quarterly" | "final_declaration";
  businessId: string | null;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: "open" | "fulfilled";
  receivedOn: string | null;
}

export interface StoredItsaBusiness {
  businessId: string;
  typeOfBusiness: HmrcItsaBusiness["typeOfBusiness"];
  tradingName: string | null;
  tradingType: string | null;
  linked: boolean;
}

export interface StoredItsa {
  syncedAt: Date;
  businesses: StoredItsaBusiness[];
  obligations: StoredItsaObligation[];
}

/**
 * What HMRC last said about the sole trader's Income Tax, or null when
 * Deadlines should keep working the dates out itself: Income Tax isn't
 * switched on here, the company isn't connected, or no sync has run over the
 * current connection.
 */
export async function getStoredItsa(companyId: string, environment?: HmrcEnvironment): Promise<StoredItsa | null> {
  if (!hmrcItsaEnabled()) return null;
  const env = environment ?? hmrcEnvironment();
  const db = getDb();
  const [connection] = await db
    .select({ syncedAt: hmrcConnections.itsaSyncedAt })
    .from(hmrcConnections)
    .where(
      and(
        eq(hmrcConnections.companyId, companyId),
        eq(hmrcConnections.environment, env),
        isNull(hmrcConnections.revokedAt),
        isNotNull(hmrcConnections.itsaSyncedAt),
      ),
    )
    .limit(1);
  if (!connection?.syncedAt) return null;
  const [businesses, obligations] = await Promise.all([
    db
      .select({
        businessId: itsaBusinesses.businessId,
        typeOfBusiness: itsaBusinesses.typeOfBusiness,
        tradingName: itsaBusinesses.tradingName,
        tradingType: itsaBusinesses.tradingType,
        linked: itsaBusinesses.linked,
      })
      .from(itsaBusinesses)
      .where(and(eq(itsaBusinesses.companyId, companyId), eq(itsaBusinesses.environment, env)))
      .orderBy(asc(itsaBusinesses.typeOfBusiness), asc(itsaBusinesses.businessId)),
    db
      .select({
        kind: itsaObligations.kind,
        businessId: itsaObligations.businessId,
        periodStart: itsaObligations.periodStart,
        periodEnd: itsaObligations.periodEnd,
        dueDate: itsaObligations.dueDate,
        status: itsaObligations.status,
        receivedOn: itsaObligations.receivedOn,
      })
      .from(itsaObligations)
      .where(and(eq(itsaObligations.companyId, companyId), eq(itsaObligations.environment, env)))
      .orderBy(asc(itsaObligations.dueDate), asc(itsaObligations.periodEnd)),
  ]);
  return { syncedAt: connection.syncedAt, businesses, obligations };
}

/** Sole traders with a National Insurance number and an active connection here, for the daily sync. */
export async function companiesToSyncItsa(environment: HmrcEnvironment = hmrcEnvironment()): Promise<string[]> {
  const rows = await getDb()
    .select({ companyId: hmrcConnections.companyId, scopes: hmrcConnections.scopes })
    .from(hmrcConnections)
    .innerJoin(companies, eq(companies.id, hmrcConnections.companyId))
    .where(
      and(
        eq(hmrcConnections.environment, environment),
        isNull(hmrcConnections.revokedAt),
        eq(companies.entityType, "sole_trader"),
        isNotNull(companies.nino),
        // A demo company's connection is a stand-in with no tokens.
        eq(companies.isDemo, false),
      ),
    );
  return rows
    .filter((r) => HMRC_ITSA_SCOPES.every((s) => r.scopes.split(" ").includes(s)))
    .map((r) => r.companyId);
}
