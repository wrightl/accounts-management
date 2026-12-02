import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import {
  companies,
  hmrcConnections,
  itsaBusinesses,
  itsaCategoryMappings,
  itsaObligations,
  taxSubmissions,
} from "@/db/schema";
import { secretBoxConfigured } from "@/lib/crypto/secret-box";
import { demoReference } from "@/lib/demo/guard";
import { lockDemoReset } from "@/lib/demo/wipe";
import { addDays, at, previousWorkday } from "@/lib/demo/calendar";
import { DEMO_NINO, type DemoProfile } from "@/lib/demo/story";
import { DEFAULT_CATEGORY_MAPPING, type CategoryMapping } from "@/lib/income-tax/categories";
import { finalDeclarationDueDate, quarterlyPeriods, taxYearLabel, taxYearOf, taxYearStartYear } from "@/lib/income-tax/mtd";
import { getItsaPeriodSummary } from "@/lib/income-tax/period-summary";
import { sealNino } from "@/lib/income-tax/settings";
import { quarterlyPeriodKey } from "@/lib/income-tax/submit";
import { toHmrcCumulativeBody } from "@/lib/income-tax/summary";
import { HMRC_ITSA_SCOPES, hmrcEnvironment } from "@/lib/hmrc/config";

/** When MTD for Income Tax started: the demo sole trader is in from the first day. */
export const DEMO_MTD_FROM = "2026-04-06";

/**
 * Where the demo's categories go on HMRC's lines, as the owner confirmed them.
 * Only the ones Alfa can't be sure of need saying; the rest follow the defaults.
 */
const CONFIRMED: Record<string, CategoryMapping> = {
  // The demo's meals are coffee and lunches with clients: entertainment, which isn't allowable.
  Meals: { line: "businessEntertainmentCosts", disallowable: true },
  Office: { line: "adminCosts", disallowable: false },
  Equipment: { line: "otherExpenses", disallowable: false },
  Other: { line: "otherExpenses", disallowable: false },
};

/** A business id in HMRC's shape ("XBIS12345678901"), the same for a company every reset. */
export function demoBusinessId(companyId: string): string {
  const digits = companyId.replace(/[^0-9]/g, "").padEnd(11, "7").slice(0, 11);
  return `XBIS${digits}`;
}

/**
 * What HMRC would hold for the demo sole trader under Making Tax Digital for
 * Income Tax, added after writeDemoVatHistory:
 *
 *  - the stand-in connection also covers Income Tax, synced now;
 *  - a made-up National Insurance number (sealed as usual, when this server
 *    can seal one) and one self-employment business, linked;
 *  - the owner's answers on where the uncertain categories go, so updates
 *    aren't held up by questions;
 *  - an obligation for each quarter that has started since April 2026 and a
 *    final declaration for each of those tax years; quarters already due are
 *    sent, each update worked out by the app itself with a DEMO- reference.
 *
 * Runs after the books are committed, because the updates come from
 * getItsaPeriodSummary, which reads them.
 */
export async function writeDemoItsaHistory(params: {
  companyId: string;
  profile: DemoProfile;
  submittedByUserId: string;
  today: string;
  now?: Date;
}): Promise<void> {
  const { companyId, profile, submittedByUserId, today } = params;
  if (profile.entityType !== "sole_trader" || today < DEMO_MTD_FROM) return;
  const now = params.now ?? new Date();
  const environment = hmrcEnvironment();
  const businessId = demoBusinessId(companyId);
  const db = getDb();

  await db.transaction(async (tx) => {
    // Under the reset's lock, and starting clean (see writeDemoVatHistory).
    await lockDemoReset(tx, companyId);
    await tx.delete(itsaBusinesses).where(eq(itsaBusinesses.companyId, companyId));
    await tx.delete(itsaCategoryMappings).where(eq(itsaCategoryMappings.companyId, companyId));
    await tx
      .update(hmrcConnections)
      .set({ scopes: ["read:vat", "write:vat", ...HMRC_ITSA_SCOPES].join(" "), itsaSyncedAt: now })
      .where(
        and(
          eq(hmrcConnections.companyId, companyId),
          eq(hmrcConnections.environment, environment),
          isNull(hmrcConnections.revokedAt),
        ),
      );
    if (secretBoxConfigured()) {
      await tx.update(companies).set({ nino: sealNino(DEMO_NINO) }).where(eq(companies.id, companyId));
    }
    await tx.insert(itsaBusinesses).values({
      companyId,
      environment,
      businessId,
      typeOfBusiness: "self-employment",
      tradingName: profile.company.name,
      linked: true,
      syncedAt: now,
    });
    await tx.insert(itsaCategoryMappings).values(
      Object.keys(DEFAULT_CATEGORY_MAPPING).map((category) => {
        const confirmed = CONFIRMED[category] ?? DEFAULT_CATEGORY_MAPPING[category]!;
        return {
          companyId,
          category,
          line: confirmed.line,
          disallowable: confirmed.disallowable,
          updatedByUserId: submittedByUserId,
          updatedAt: at(DEMO_MTD_FROM, 10),
        };
      }),
    );
  });

  // Obligations, from the first MTD year to this one.
  const quarters: Array<{ periodStart: string; periodEnd: string; dueDate: string; taxYear: string; sentOn: string | null }> = [];
  const finals: Array<{ taxYear: string }> = [];
  for (let y = taxYearStartYear(taxYearOf(DEMO_MTD_FROM)); y <= taxYearStartYear(taxYearOf(today)); y++) {
    const taxYear = taxYearLabel(y);
    finals.push({ taxYear });
    const periods = quarterlyPeriods(taxYear);
    for (const [i, q] of periods.entries()) {
      // Only quarters that have started.
      if (i > 0 && periods[i - 1]!.periodEnd >= today) break;
      const sentOn = previousWorkday(addDays(q.dueDate, -9));
      quarters.push({ ...q, sentOn: q.periodEnd < today && sentOn <= today ? sentOn : null });
    }
  }

  const sent: Array<{ q: (typeof quarters)[number]; body: Record<string, unknown> }> = [];
  for (const q of quarters) {
    if (!q.sentOn) continue;
    const summary = await getItsaPeriodSummary(companyId, q);
    if (!summary.ok) continue;
    sent.push({ q, body: toHmrcCumulativeBody(summary.summary, q) as Record<string, unknown> });
  }

  await db.transaction(async (tx) => {
    await lockDemoReset(tx, companyId);
    await tx.delete(itsaObligations).where(eq(itsaObligations.companyId, companyId));
    await tx
      .delete(taxSubmissions)
      .where(
        and(
          eq(taxSubmissions.companyId, companyId),
          inArray(taxSubmissions.kind, ["itsa_quarterly", "itsa_final_declaration"]),
        ),
      );
    await tx.insert(itsaObligations).values([
      ...quarters.map((q) => ({
        companyId,
        environment,
        kind: "quarterly" as const,
        businessId,
        periodStart: q.periodStart,
        periodEnd: q.periodEnd,
        dueDate: q.dueDate,
        status: q.sentOn ? ("fulfilled" as const) : ("open" as const),
        receivedOn: q.sentOn,
        syncedAt: now,
      })),
      ...finals.map((f) => ({
        companyId,
        environment,
        kind: "final_declaration" as const,
        businessId: null,
        periodStart: `${taxYearStartYear(f.taxYear)}-04-06`,
        periodEnd: `${taxYearStartYear(f.taxYear) + 1}-04-05`,
        dueDate: finalDeclarationDueDate(f.taxYear),
        status: "open" as const,
        receivedOn: null,
        syncedAt: now,
      })),
    ]);
    for (const { q, body } of sent) {
      const id = randomUUID();
      const submittedAt = at(q.sentOn!, 10);
      await tx.insert(taxSubmissions).values({
        id,
        companyId,
        kind: "itsa_quarterly",
        environment,
        periodKey: quarterlyPeriodKey(businessId, q.periodEnd),
        periodStart: q.periodStart,
        periodEnd: q.periodEnd,
        request: body,
        response: { accepted: true, receivedAt: submittedAt.toISOString(), demo: true },
        httpStatus: 204,
        receiptId: demoReference(id),
        submittedByUserId,
        submittedAt,
      });
    }
  });
}
