import "server-only";
import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, itsaAnnualSubmissions, itsaLosses, itsaObligations, taxSubmissions, users } from "@/db/schema";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { sendEmail } from "@/lib/email";
import { reportError } from "@/lib/errors/report";
import { escapeHtml } from "@/lib/html";
import { HmrcNotConfiguredError, hmrcEnvironment } from "@/lib/hmrc/config";
import { getHmrcAccessToken, HmrcNotConnectedError } from "@/lib/hmrc/connections";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { fetchItsaFinalDeclarationObligations, getStoredItsa } from "@/lib/hmrc/itsa";
import {
  createBroughtForwardLoss,
  deleteAnnualSummary,
  listBroughtForwardLosses,
  submitAnnualSummary,
  submitFinalDeclaration,
  yearEndErrorMessage,
} from "@/lib/hmrc/itsa-year-end";
import { HmrcOAuthError } from "@/lib/hmrc/oauth";
import { getLatestCalculation, type StoredCalculation } from "@/lib/income-tax/calculations";
import { poundsInputToPence, taxYearEnd, taxYearOf, taxYearStartYear } from "@/lib/income-tax/mtd";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import { formatGBP } from "@/lib/money";
import { beginTaxSubmission, IN_FLIGHT_MS, recordTaxSubmission, releaseTaxSubmission } from "@/lib/tax/submissions";

/**
 * The end of a tax year for Making Tax Digital for Income Tax (roadmap item
 * 19, PR 5): year-end adjustments and capital allowances entered by hand,
 * losses from earlier years carried forward, and the final declaration.
 */

export interface AnnualField {
  key: string;
  section: "allowances" | "adjustments";
  label: string;
  hint: string;
}

/** The year-end figures Alfa asks for. Capital allowances are entered by hand until the asset register (item 20). */
export const ANNUAL_FIELDS: AnnualField[] = [
  {
    key: "annualInvestmentAllowance",
    section: "allowances",
    label: "Annual Investment Allowance",
    hint: "Equipment, machinery and vans bought this year, claimed in full up to the annual limit.",
  },
  {
    key: "capitalAllowanceMainPool",
    section: "allowances",
    label: "Writing down allowance, main pool",
    hint: "18% a year on the main pool of plant and machinery not claimed in full.",
  },
  {
    key: "capitalAllowanceSpecialRatePool",
    section: "allowances",
    label: "Writing down allowance, special rate pool",
    hint: "6% a year on integral features, long-life assets and cars with higher emissions.",
  },
  {
    key: "zeroEmissionsCarAllowance",
    section: "allowances",
    label: "Zero-emission car allowance",
    hint: "100% first year allowance on a new zero-emission car.",
  },
  {
    key: "allowanceOnSales",
    section: "allowances",
    label: "Balancing allowance on sale",
    hint: "When an asset is sold for less than its written down value.",
  },
  {
    key: "goodsAndServicesOwnUse",
    section: "adjustments",
    label: "Goods or services taken for your own use",
    hint: "Added to profit at what they would sell for.",
  },
  {
    key: "balancingChargeOther",
    section: "adjustments",
    label: "Balancing charges",
    hint: "When an asset is sold for more than its written down value.",
  },
  {
    key: "includedNonTaxableProfits",
    section: "adjustments",
    label: "Non-taxable income included in the figures",
    hint: "Taken off profit.",
  },
];

const FIELD_KEYS = new Set(ANNUAL_FIELDS.map((f) => f.key));

/** HMRC's annual submission body: pounds, only the figures given. */
export function annualSummaryBody(figures: Record<string, number>): Record<string, unknown> {
  const section = (name: AnnualField["section"]) =>
    Object.fromEntries(
      ANNUAL_FIELDS.filter((f) => f.section === name && figures[f.key])
        .map((f) => [f.key, figures[f.key]! / 100]),
    );
  const allowances = section("allowances");
  const adjustments = section("adjustments");
  return {
    ...(Object.keys(adjustments).length ? { adjustments } : {}),
    ...(Object.keys(allowances).length ? { allowances } : {}),
  };
}

export interface AnnualSubmission {
  figures: Record<string, number>;
  nothingToAdd: boolean;
  sentAt: Date | null;
  sentCorrelationId: string | null;
  /** HMRC holds figures Alfa sent, which may not be the ones saved now. */
  hmrcHasFigures: boolean;
  updatedAt: Date;
}

export async function getAnnualSubmission(companyId: string, taxYear: string): Promise<AnnualSubmission | null> {
  const [row] = await getDb()
    .select({
      figures: itsaAnnualSubmissions.figures,
      nothingToAdd: itsaAnnualSubmissions.nothingToAdd,
      sentAt: itsaAnnualSubmissions.sentAt,
      sentCorrelationId: itsaAnnualSubmissions.sentCorrelationId,
      hmrcHasFigures: itsaAnnualSubmissions.hmrcHasFigures,
      updatedAt: itsaAnnualSubmissions.updatedAt,
    })
    .from(itsaAnnualSubmissions)
    .where(
      and(
        eq(itsaAnnualSubmissions.companyId, companyId),
        eq(itsaAnnualSubmissions.environment, hmrcEnvironment()),
        eq(itsaAnnualSubmissions.taxYear, taxYear),
      ),
    )
    .limit(1);
  return row ?? null;
}

export type SaveResult = { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Whether the final declaration for a tax year is with HMRC: HMRC's
 * obligation says so, or Alfa has a receipt or HMRC's confirmation. After
 * that, nothing that feeds the year's calculation may change.
 */
export async function isFinalDeclarationFiled(companyId: string, taxYear: string): Promise<boolean> {
  const db = getDb();
  const environment = hmrcEnvironment();
  const [obligation] = await db
    .select({ id: itsaObligations.id })
    .from(itsaObligations)
    .where(
      and(
        eq(itsaObligations.companyId, companyId),
        eq(itsaObligations.environment, environment),
        eq(itsaObligations.kind, "final_declaration"),
        eq(itsaObligations.periodEnd, taxYearEnd(taxYear)),
        eq(itsaObligations.status, "fulfilled"),
      ),
    )
    .limit(1);
  if (obligation) return true;
  const submissions = await db
    .select({ receiptId: taxSubmissions.receiptId, response: taxSubmissions.response })
    .from(taxSubmissions)
    .where(
      and(
        eq(taxSubmissions.companyId, companyId),
        eq(taxSubmissions.environment, environment),
        eq(taxSubmissions.kind, "itsa_final_declaration"),
        eq(taxSubmissions.periodKey, taxYear),
      ),
    );
  return submissions.some(
    (s) => s.receiptId || (s.response as { confirmedByRetrieval?: unknown } | null)?.confirmedByRetrieval === true,
  );
}

const FILED_ERROR = "The final declaration for this tax year is with HMRC, so its figures can't change in Alfa.";

/**
 * Save the year-end figures as typed. A change means HMRC's copy is out of
 * date, so it has to be sent (or, for "nothing to add", cleared) again.
 */
export async function saveAnnualFigures(
  companyId: string,
  userId: string,
  taxYear: string,
  values: Record<string, string>,
  nothingToAdd: boolean,
): Promise<SaveResult> {
  if (!/^\d{4}-\d{2}$/.test(taxYear)) return { ok: false, error: "That tax year isn't valid." };
  if (await isFinalDeclarationFiled(companyId, taxYear)) return { ok: false, error: FILED_ERROR };
  const figures: Record<string, number> = {};
  const fieldErrors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(values)) {
    if (!FIELD_KEYS.has(key) || !raw.trim()) continue;
    const pence = poundsInputToPence(raw);
    if (pence === null) fieldErrors[key] = "Enter an amount in pounds, like 1,200.";
    else if (pence > 0) figures[key] = pence;
  }
  if (Object.keys(fieldErrors).length) return { ok: false, error: "Check the amounts.", fieldErrors };
  if (nothingToAdd && Object.keys(figures).length) {
    return { ok: false, error: "Either enter figures or confirm there's nothing to add, not both." };
  }
  const environment = hmrcEnvironment();
  await getDb()
    .insert(itsaAnnualSubmissions)
    .values({ companyId, environment, taxYear, figures, nothingToAdd, updatedByUserId: userId })
    .onConflictDoUpdate({
      target: [itsaAnnualSubmissions.companyId, itsaAnnualSubmissions.environment, itsaAnnualSubmissions.taxYear],
      // hmrcHasFigures is left alone: HMRC still has whatever was sent last.
      set: { figures, nothingToAdd, updatedByUserId: userId, updatedAt: new Date(), sentAt: null, sentCorrelationId: null },
    });
  return { ok: true };
}

async function linkedBusinessAndNino(companyId: string): Promise<{ businessId: string; nino: string } | string> {
  const [settings, stored] = await Promise.all([getIncomeTaxSettings(companyId), getStoredItsa(companyId)]);
  const businessId = stored?.businesses.find((b) => b.linked)?.businessId;
  if (!businessId) return "Connect to HMRC and choose which of your businesses these books are for on the Income Tax page.";
  if (!settings.nino) return "Add your National Insurance number on the Income Tax page first.";
  return { businessId, nino: settings.nino };
}

/**
 * Send the saved year-end figures to HMRC, replacing HMRC's copy. With
 * "nothing to add" after figures were sent, HMRC's copy is cleared instead.
 * The saved row is only marked sent if it still holds what was sent.
 */
export async function sendAnnualSummary(params: {
  companyId: string;
  userId: string;
  taxYear: string;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<SaveResult> {
  const { companyId, taxYear } = params;
  const now = params.now ?? new Date();
  if (await isFinalDeclarationFiled(companyId, taxYear)) return { ok: false, error: FILED_ERROR };
  const saved = await getAnnualSubmission(companyId, taxYear);
  if (!saved || (!saved.nothingToAdd && Object.keys(saved.figures).length === 0)) {
    return { ok: false, error: "Enter the year-end figures, or confirm there's nothing to add, first." };
  }
  if (saved.nothingToAdd && !saved.hmrcHasFigures) {
    return { ok: false, error: "There's nothing to send: you confirmed there are no year-end figures." };
  }
  const who = await linkedBusinessAndNino(companyId);
  if (typeof who === "string") return { ok: false, error: who };
  const base = { ...who, taxYear, fraud: params.fraud, actorUserId: params.userId, testScenario: params.testScenario };
  const opts = { fetchImpl: params.fetchImpl, now };
  const outcome = saved.nothingToAdd
    ? await deleteAnnualSummary(companyId, base, opts)
    : await submitAnnualSummary(companyId, { ...base, body: annualSummaryBody(saved.figures) }, opts);
  // Clearing something HMRC no longer has leaves it cleared all the same.
  const accepted = outcome.ok || (saved.nothingToAdd && outcome.status === 404);
  if (!accepted) return { ok: false, error: yearEndErrorMessage(outcome) };

  const db = getDb();
  const thisYear = and(
    eq(itsaAnnualSubmissions.companyId, companyId),
    eq(itsaAnnualSubmissions.environment, hmrcEnvironment()),
    eq(itsaAnnualSubmissions.taxYear, taxYear),
  );
  // What HMRC holds now, whatever has been saved since.
  await db.update(itsaAnnualSubmissions).set({ hmrcHasFigures: !saved.nothingToAdd }).where(thisYear);
  const marked = await db
    .update(itsaAnnualSubmissions)
    .set({ sentAt: now, sentCorrelationId: outcome.correlationId })
    .where(and(thisYear, eq(itsaAnnualSubmissions.updatedAt, saved.updatedAt)))
    .returning({ id: itsaAnnualSubmissions.id });
  if (marked.length === 0) {
    return { ok: false, error: "The figures were changed while Alfa was sending them. Send them again." };
  }
  return { ok: true };
}

export interface StoredLoss {
  taxYearBroughtForwardFrom: string;
  lossPence: number;
  /** Null while Alfa is waiting for HMRC to confirm it has the loss. */
  hmrcLossId: string | null;
  createdAt: Date;
}

export async function listLosses(companyId: string): Promise<StoredLoss[]> {
  return getDb()
    .select({
      taxYearBroughtForwardFrom: itsaLosses.taxYearBroughtForwardFrom,
      lossPence: itsaLosses.lossPence,
      hmrcLossId: itsaLosses.hmrcLossId,
      createdAt: itsaLosses.createdAt,
    })
    .from(itsaLosses)
    .where(and(eq(itsaLosses.companyId, companyId), eq(itsaLosses.environment, hmrcEnvironment())))
    .orderBy(asc(itsaLosses.taxYearBroughtForwardFrom));
}

/**
 * Tell HMRC about a self-employment loss from an earlier year, to set against
 * later profits. The year is claimed here first (a row without HMRC's id,
 * under the unique index), so two attempts at once can't both send. After an
 * attempt HMRC didn't answer, Alfa asks HMRC whether it has the loss before
 * sending again.
 */
export async function addBroughtForwardLoss(params: {
  companyId: string;
  userId: string;
  taxYearBroughtForwardFrom: string;
  /** The tax year being finalised, whose calculation the loss feeds. */
  forTaxYear: string;
  amount: string;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<SaveResult> {
  const { companyId } = params;
  const year = params.taxYearBroughtForwardFrom;
  if (!/^\d{4}-\d{2}$/.test(year) || taxYearStartYear(year) < 2018) {
    return { ok: false, error: "Choose a tax year from 2018 to 2019 on." };
  }
  if (taxYearStartYear(year) >= taxYearStartYear(taxYearOf(todayIsoDate(params.now)))) {
    return { ok: false, error: "A loss to carry forward comes from a tax year that has ended." };
  }
  if (!/^\d{4}-\d{2}$/.test(params.forTaxYear) || taxYearStartYear(year) >= taxYearStartYear(params.forTaxYear)) {
    return { ok: false, error: "A loss to carry forward comes from a year before the one being finalised." };
  }
  if (await isFinalDeclarationFiled(companyId, params.forTaxYear)) return { ok: false, error: FILED_ERROR };
  const lossPence = poundsInputToPence(params.amount);
  if (!lossPence) {
    const error = "Enter the loss in pounds, like 4,500.";
    return { ok: false, error, fieldErrors: { amount: error } };
  }
  const who = await linkedBusinessAndNino(companyId);
  if (typeof who === "string") return { ok: false, error: who };
  const environment = hmrcEnvironment();
  const db = getDb();
  const thisLoss = and(
    eq(itsaLosses.companyId, companyId),
    eq(itsaLosses.environment, environment),
    eq(itsaLosses.businessId, who.businessId),
    eq(itsaLosses.taxYearBroughtForwardFrom, year),
  );
  const call = {
    ...who,
    taxYearBroughtForwardFrom: year,
    fraud: params.fraud,
    actorUserId: params.userId,
    testScenario: params.testScenario,
  };
  const now = params.now ?? new Date();
  const opts = { fetchImpl: params.fetchImpl, now };

  // Claim the year: only the attempt that inserts the row, or finds its own unanswered one, goes on.
  const claimed = await db
    .insert(itsaLosses)
    .values({
      companyId,
      environment,
      businessId: who.businessId,
      taxYearBroughtForwardFrom: year,
      lossPence,
      createdByUserId: params.userId,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: itsaLosses.id });
  if (claimed.length === 0) {
    const [existing] = await db
      .select({ hmrcLossId: itsaLosses.hmrcLossId, createdAt: itsaLosses.createdAt })
      .from(itsaLosses)
      .where(thisLoss)
      .limit(1);
    if (existing?.hmrcLossId) return { ok: false, error: "Alfa has already told HMRC about a loss from that year." };
    // Claimed moments ago: another attempt is still waiting for HMRC.
    if (existing && now.getTime() - existing.createdAt.getTime() < IN_FLIGHT_MS) {
      return { ok: false, error: "This loss is already on its way to HMRC. Wait a minute, then refresh the page." };
    }
    // An earlier attempt went unanswered. Take the claim over, which only one
    // retry can do: the update matches the claim time this one read.
    const retaken = await db
      .update(itsaLosses)
      .set({ createdAt: now, lossPence })
      .where(and(thisLoss, isNull(itsaLosses.hmrcLossId), eq(itsaLosses.createdAt, existing!.createdAt)))
      .returning({ id: itsaLosses.id });
    if (retaken.length === 0) {
      return { ok: false, error: "This loss is already on its way to HMRC. Wait a minute, then refresh the page." };
    }
    // HMRC may have it already.
    const held = await listBroughtForwardLosses(companyId, call, opts);
    if (held[0]) {
      await db.update(itsaLosses).set({ hmrcLossId: held[0].lossId }).where(thisLoss);
      return { ok: false, error: "HMRC already has this loss from the earlier attempt, so it wasn't sent again." };
    }
  }

  let outcome: Awaited<ReturnType<typeof createBroughtForwardLoss>>;
  try {
    outcome = await createBroughtForwardLoss(companyId, { ...call, lossPence }, opts);
  } catch (e) {
    // Never sent (no connection or access): let the claim go.
    if (e instanceof HmrcNotConnectedError || e instanceof HmrcNotConfiguredError || e instanceof HmrcOAuthError) {
      await db.delete(itsaLosses).where(and(thisLoss, isNull(itsaLosses.hmrcLossId)));
      return { ok: false, error: e.message };
    }
    // Maybe sent: keep the claim, so the next attempt asks HMRC first.
    return { ok: false, error: yearEndErrorMessage({ status: null, code: null, message: "" }) };
  }
  if (!outcome.ok) {
    if (outcome.status !== null && outcome.status < 500) {
      // HMRC refused it, so nothing is held there: let the claim go.
      await db.delete(itsaLosses).where(and(thisLoss, isNull(itsaLosses.hmrcLossId)));
    }
    return { ok: false, error: yearEndErrorMessage(outcome) };
  }
  await db.update(itsaLosses).set({ hmrcLossId: outcome.value }).where(thisLoss);
  return { ok: true };
}

/** HMRC's declaration for the final declaration, shown before it is made. For an accountant to confirm. */
export const FINAL_DECLARATION_TEXT =
  "I declare that the information and self assessment I have filed are, to the best of my knowledge and belief, correct and complete. I understand that I may have to pay financial penalties and face prosecution if I give false information.";

export interface FinalDeclarationReadiness {
  taxYear: string;
  taxYearEnded: boolean;
  /** Quarterly updates HMRC expects for the year, and how many it has. */
  quarterly: { expected: number; received: number };
  /** needs_clearing: there are none now, but HMRC still has figures sent earlier. */
  annual: "sent" | "nothing_to_add" | "needs_clearing" | "changed" | "missing";
  /** HMRC's final declaration obligation for the year, when Alfa has it. */
  filed: boolean;
  /** The latest calculation Alfa asked HMRC for with a view to finalising. */
  calculation: StoredCalculation | null;
  /** Year-end figures or losses went to HMRC after that calculation was asked for, so it doesn't include them. */
  calculationOutOfDate: boolean;
}

export async function getFinalDeclarationReadiness(
  companyId: string,
  taxYear: string,
  today: string = todayIsoDate(),
): Promise<FinalDeclarationReadiness> {
  const [stored, annual, calculation, losses] = await Promise.all([
    getStoredItsa(companyId),
    getAnnualSubmission(companyId, taxYear),
    getLatestCalculation(companyId, { taxYear, type: "intent-to-finalise" }),
    listLosses(companyId),
  ]);
  const askedAt = calculation?.triggeredAt.getTime() ?? Infinity;
  const changedSince =
    (annual?.sentAt != null && annual.sentAt.getTime() > askedAt) ||
    losses.some((l) => l.hmrcLossId && l.createdAt.getTime() > askedAt);
  const ofYear = (stored?.obligations ?? []).filter((o) => taxYearOf(o.periodEnd) === taxYear);
  const quarterly = ofYear.filter((o) => o.kind === "quarterly");
  return {
    taxYear,
    taxYearEnded: today > taxYearEnd(taxYear),
    quarterly: { expected: quarterly.length, received: quarterly.filter((o) => o.status === "fulfilled").length },
    annual: !annual
      ? "missing"
      : annual.nothingToAdd
        ? annual.hmrcHasFigures
          ? "needs_clearing"
          : "nothing_to_add"
        : annual.sentAt
          ? "sent"
          : Object.keys(annual.figures).length
            ? "changed"
            : "missing",
    filed: ofYear.some((o) => o.kind === "final_declaration" && o.status === "fulfilled"),
    calculation,
    calculationOutOfDate: Boolean(calculation) && changedSince,
  };
}

/** What still stands between the business and the final declaration. */
export function finalDeclarationBlockers(r: FinalDeclarationReadiness): string[] {
  const out: string[] = [];
  if (r.filed) return ["HMRC already has the final declaration for this tax year."];
  if (!r.taxYearEnded) out.push("The final declaration can only be made once the tax year has ended on 5 April.");
  if (r.quarterly.expected === 0) out.push("Connect to HMRC on the Income Tax page, so Alfa has HMRC's periods for this year.");
  else if (r.quarterly.received < r.quarterly.expected) {
    out.push(`Send the quarterly updates first: HMRC has ${r.quarterly.received} of ${r.quarterly.expected}.`);
  }
  if (r.annual === "missing") out.push("Enter the year-end adjustments and allowances, or confirm there are none.");
  if (r.annual === "changed") out.push("Send the year-end adjustments and allowances to HMRC.");
  if (r.annual === "needs_clearing") {
    out.push("HMRC still has the year-end figures sent earlier. Send to HMRC to clear them, as you've said there are none.");
  }
  if (!r.calculation) out.push("Ask HMRC for the final calculation.");
  else if (!r.calculation.summary) out.push("HMRC is still working out the final calculation.");
  else if (r.calculation.summary.errors.length) out.push("HMRC's final calculation has errors to fix first.");
  if (r.calculationOutOfDate) {
    out.push("Your year-end figures or losses went to HMRC after the final calculation. Ask HMRC for a new final calculation.");
  }
  return out;
}

export type FinalDeclarationResult =
  | { ok: true; submissionId: string; receiptId: string }
  | { ok: false; error: string; submissionId?: string };

/**
 * Make the final declaration: agree to HMRC's final calculation for the year.
 * As with returns and updates, the year is claimed before sending and HMRC is
 * asked first after an unanswered attempt. Once HMRC has it, the books are
 * locked to the end of the tax year.
 */
export async function makeFinalDeclaration(params: {
  companyId: string;
  userId: string;
  taxYear: string;
  /** The calculation the person read and agreed to. */
  calculationId: string;
  declared: boolean;
  /** Every other income for the year is already with HMRC. */
  otherIncomeConfirmed: boolean;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<FinalDeclarationResult> {
  const { companyId, userId, taxYear } = params;
  const now = params.now ?? new Date();
  if (!params.otherIncomeConfirmed) {
    return { ok: false, error: "Confirm that HMRC has all your other income for the year first." };
  }
  if (!params.declared) return { ok: false, error: "Confirm the declaration first." };
  const readiness = await getFinalDeclarationReadiness(companyId, taxYear, todayIsoDate(now));
  const blockers = finalDeclarationBlockers(readiness);
  if (blockers.length) return { ok: false, error: blockers[0]! };
  if (readiness.calculation?.calculationId !== params.calculationId) {
    return { ok: false, error: "There's a newer calculation from HMRC. Check it before making the declaration." };
  }
  const who = await linkedBusinessAndNino(companyId);
  if (typeof who === "string") return { ok: false, error: who };

  const environment = hmrcEnvironment();
  const end = taxYearEnd(taxYear);
  const record = {
    companyId,
    kind: "itsa_final_declaration" as const,
    environment,
    periodKey: taxYear,
    periodStart: `${taxYearStartYear(taxYear)}-04-06`,
    periodEnd: end,
    request: { calculationId: params.calculationId, declaration: FINAL_DECLARATION_TEXT },
    submittedByUserId: userId,
    lockThrough: end,
  };
  const call = {
    nino: who.nino,
    taxYear,
    calculationId: params.calculationId,
    fraud: params.fraud,
    actorUserId: userId,
    testScenario: params.testScenario,
  };
  const opts = { fetchImpl: params.fetchImpl, now };

  try {
    await getHmrcAccessToken(companyId, { now, fetchImpl: params.fetchImpl });
  } catch (e) {
    const reason = notSentReason(e);
    if (reason) return { ok: false, error: reason };
    throw e;
  }
  const claim = await beginTaxSubmission({ ...record, now });
  if (!claim.ok) {
    return {
      ok: false,
      error:
        claim.reason === "in_flight"
          ? "The final declaration is already on its way to HMRC. Wait a minute, then refresh the page."
          : "The final declaration for this year has already been made from Alfa.",
    };
  }
  const submissionId = claim.submissionId;

  let outcome: Awaited<ReturnType<typeof submitFinalDeclaration>>;
  try {
    if (claim.earlierUnanswered) {
      const obligations = await fetchItsaFinalDeclarationObligations(companyId, call, opts);
      if (obligations.some((o) => taxYearOf(o.periodEndDate) === taxYear && o.status === "fulfilled")) {
        await recordTaxSubmission({
          ...record,
          submissionId,
          response: { confirmedByRetrieval: true },
          httpStatus: 200,
          receiptId: null,
          confirmedFiled: true,
        });
        await markFinalFulfilled(companyId, taxYear, todayIsoDate(now), userId);
        return {
          ok: false,
          submissionId,
          error: "HMRC already has the final declaration from the earlier attempt, so it wasn't sent again. The books are locked to the end of the tax year.",
        };
      }
    }
    outcome = await submitFinalDeclaration(companyId, call, opts);
  } catch (e) {
    const reason = notSentReason(e);
    if (reason) {
      await releaseTaxSubmission(companyId, submissionId);
      return { ok: false, error: reason };
    }
    await recordTaxSubmission({
      ...record,
      submissionId,
      response: { code: "NO_ANSWER", message: e instanceof Error ? e.message : String(e) },
      httpStatus: null,
      receiptId: null,
    });
    await reportError({ source: "income_tax.final_declaration", error: e, companyId, actorUserId: userId });
    return { ok: false, submissionId, error: yearEndErrorMessage({ status: null, code: null, message: "" }) };
  }

  if (!outcome.ok) {
    await recordTaxSubmission({
      ...record,
      submissionId,
      response:
        outcome.body && typeof outcome.body === "object"
          ? (outcome.body as Record<string, unknown>)
          : { code: outcome.code ?? "NO_ANSWER", message: outcome.message },
      httpStatus: outcome.status,
      receiptId: null,
      correlationId: outcome.correlationId,
    });
    return { ok: false, submissionId, error: yearEndErrorMessage(outcome) };
  }

  const receiptId = outcome.correlationId ?? `accepted-${now.toISOString()}`;
  await recordTaxSubmission({
    ...record,
    submissionId,
    response: { accepted: true, receivedAt: now.toISOString() },
    httpStatus: outcome.status,
    receiptId,
    correlationId: outcome.correlationId,
  });
  await markFinalFulfilled(companyId, taxYear, todayIsoDate(now), userId);
  await emailReceipt(companyId, userId, taxYear, receiptId, readiness.calculation!, now).catch((e: unknown) =>
    reportError({ source: "income_tax.final_receipt_email", error: e, companyId, actorUserId: userId }),
  );
  return { ok: true, submissionId, receiptId };
}

function notSentReason(e: unknown): string | null {
  if (e instanceof HmrcNotConnectedError || e instanceof HmrcNotConfiguredError) return e.message;
  if (e instanceof HmrcOAuthError) {
    return "HMRC didn't renew Alfa's access, so nothing was sent. Try again, or connect to HMRC again in Settings.";
  }
  return null;
}

async function markFinalFulfilled(companyId: string, taxYear: string, receivedOn: string, userId: string) {
  try {
    await getDb()
      .update(itsaObligations)
      .set({ status: "fulfilled", receivedOn })
      .where(
        and(
          eq(itsaObligations.companyId, companyId),
          eq(itsaObligations.environment, hmrcEnvironment()),
          eq(itsaObligations.kind, "final_declaration"),
          eq(itsaObligations.periodEnd, taxYearEnd(taxYear)),
        ),
      );
  } catch (e) {
    await reportError({ source: "income_tax.final_mark_fulfilled", error: e, companyId, actorUserId: userId });
  }
}

async function emailReceipt(
  companyId: string,
  userId: string,
  taxYear: string,
  receiptId: string,
  calculation: StoredCalculation,
  receivedAt: Date,
) {
  // Not filtered on users.company_id, which is only the company the person has open now: userId comes from the session.
  const [user] = await getDb()
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), isNotNull(users.email)))
    .limit(1);
  const [company] = await getDb()
    .select({ name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!user?.email) return;
  const years = `${taxYearStartYear(taxYear)} to ${taxYearStartYear(taxYear) + 1}`;
  const lines = [
    `HMRC received the final declaration for ${company?.name ?? "your business"}, tax year ${years}.`,
    `Reference: ${receiptId}`,
    `Received: ${receivedAt.toISOString()}`,
    ...(calculation.summary?.totalDuePence != null
      ? [`Income Tax and National Insurance for the year: ${formatGBP(calculation.summary.totalDuePence)}`]
      : []),
    `Pay any balance by ${formatIsoDateLong(`${taxYearStartYear(taxYear) + 2}-01-31`)}.`,
    "The books are now locked up to the end of the tax year.",
  ];
  await sendEmail({
    to: user.email,
    subject: `Final declaration received by HMRC: ${years}`,
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  });
}

/** Final declarations made from Alfa, newest first, for the history on the year page. */
export async function listFinalDeclarationAttempts(companyId: string, taxYear: string) {
  return getDb()
    .select({
      id: taxSubmissions.id,
      submittedAt: taxSubmissions.submittedAt,
      httpStatus: taxSubmissions.httpStatus,
      receiptId: taxSubmissions.receiptId,
    })
    .from(taxSubmissions)
    .where(
      and(
        eq(taxSubmissions.companyId, companyId),
        eq(taxSubmissions.environment, hmrcEnvironment()),
        eq(taxSubmissions.kind, "itsa_final_declaration"),
        eq(taxSubmissions.periodKey, taxYear),
      ),
    )
    .orderBy(desc(taxSubmissions.submittedAt));
}
