import "server-only";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, vatFiledReturns, vatObligations } from "@/db/schema";
import { HmrcApiError } from "@/lib/hmrc/client";
import { hmrcEnvironment, type HmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { vrnFromVatNumber } from "@/lib/hmrc/vat-obligations";
import { fetchSubmittedVatReturn } from "@/lib/hmrc/vat-returns";
import type { VatBoxes } from "@/lib/vat-return/calc";

/**
 * Read back the VAT returns HMRC holds for filed periods (roadmap item 18,
 * PR 6). Each is fetched once: HMRC doesn't change a filed return, since
 * errors go on a later one.
 */

/** At most this many returns are fetched per sync, so a first sync can't hold up the daily job. */
export const FILED_RETURNS_PER_SYNC = 4;

/** HMRC's return (pounds and pence for Boxes 1 to 5) in Alfa's units: pence for 1 to 5, whole pounds for 6 to 9. */
export function hmrcBoxesToAlfa(r: Record<string, unknown>): VatBoxes | null {
  const n = (k: string) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : null);
  const pence = (k: string) => {
    const v = n(k);
    return v === null ? null : Math.round(v * 100);
  };
  const boxes = {
    vatDueSales: pence("vatDueSales"),
    vatDueAcquisitions: pence("vatDueAcquisitions"),
    totalVatDue: pence("totalVatDue"),
    vatReclaimedCurrPeriod: pence("vatReclaimedCurrPeriod"),
    netVatDue: pence("netVatDue"),
    totalValueSalesExVAT: n("totalValueSalesExVAT"),
    totalValuePurchasesExVAT: n("totalValuePurchasesExVAT"),
    totalValueGoodsSuppliedExVAT: n("totalValueGoodsSuppliedExVAT"),
    totalAcquisitionsExVAT: n("totalAcquisitionsExVAT"),
  };
  if (Object.values(boxes).some((v) => v === null)) return null;
  return boxes as VatBoxes;
}

/**
 * Fetch HMRC's copy of each filed return Alfa hasn't read yet, newest first.
 * A return HMRC has no copy of (filed before Making Tax Digital) is stored
 * without boxes, so it isn't asked for again. One that fails for another
 * reason is left for the next sync, and doesn't stop the rest.
 */
export async function syncFiledVatReturns(params: {
  companyId: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<{ fetched: number; failed: number }> {
  const { companyId } = params;
  const now = params.now ?? new Date();
  const environment = hmrcEnvironment();
  const db = getDb();
  const [company] = await db
    .select({ vatNumber: companies.vatNumber })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const vrn = vrnFromVatNumber(company?.vatNumber ?? null);
  if (!vrn) return { fetched: 0, failed: 0 };

  const have = db
    .select({ periodKey: vatFiledReturns.periodKey })
    .from(vatFiledReturns)
    .where(and(eq(vatFiledReturns.companyId, companyId), eq(vatFiledReturns.environment, environment)));
  const due = await db
    .select({ periodKey: vatObligations.periodKey })
    .from(vatObligations)
    .where(
      and(
        eq(vatObligations.companyId, companyId),
        eq(vatObligations.environment, environment),
        eq(vatObligations.status, "fulfilled"),
        notInArray(vatObligations.periodKey, have),
      ),
    )
    .orderBy(desc(vatObligations.periodEnd))
    .limit(FILED_RETURNS_PER_SYNC);

  let fetched = 0;
  let failed = 0;
  for (const { periodKey } of due) {
    let boxes: VatBoxes | null;
    try {
      const held = await fetchSubmittedVatReturn(
        companyId,
        { vrn, periodKey, fraud: params.fraud, actorUserId: params.actorUserId, testScenario: params.testScenario },
        { fetchImpl: params.fetchImpl, now },
      );
      boxes = held ? hmrcBoxesToAlfa(held) : null;
    } catch (e) {
      if (!(e instanceof HmrcApiError)) throw e;
      failed++;
      console.warn(
        JSON.stringify({ level: "warn", msg: "hmrc.vat_filed_return_failed", companyId, periodKey, code: e.code, status: e.status }),
      );
      continue;
    }
    await db
      .insert(vatFiledReturns)
      .values({ companyId, environment, periodKey, boxes: boxes ? { ...boxes } : null, fetchedAt: now })
      .onConflictDoNothing();
    fetched++;
  }
  return { fetched, failed };
}

/** HMRC's copy of one filed return: its boxes, null when HMRC has none, or undefined when Alfa hasn't asked yet. */
export async function getHmrcFiledReturn(
  companyId: string,
  periodKey: string,
  environment: HmrcEnvironment = hmrcEnvironment(),
): Promise<{ boxes: VatBoxes | null; fetchedAt: Date } | undefined> {
  const [row] = await getDb()
    .select({ boxes: vatFiledReturns.boxes, fetchedAt: vatFiledReturns.fetchedAt })
    .from(vatFiledReturns)
    .where(
      and(
        eq(vatFiledReturns.companyId, companyId),
        eq(vatFiledReturns.environment, environment),
        eq(vatFiledReturns.periodKey, periodKey),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  return { boxes: (row.boxes as VatBoxes | null) ?? null, fetchedAt: row.fetchedAt };
}
