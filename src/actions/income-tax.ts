"use server";

import { mutate, mutateWide } from "@/lib/mutate";
import { HmrcApiError } from "@/lib/hmrc/client";
import { HmrcNotConnectedError } from "@/lib/hmrc/connections";
import { ITSA_SKIP_MESSAGES, itsaErrorMessage, linkItsaBusiness, syncItsaFromHmrc } from "@/lib/hmrc/itsa";
import { hmrcClientContext } from "@/lib/hmrc/request-context";
import { saveCategoryMappings, type MappingInput } from "@/lib/income-tax/period-summary";
import { saveNino, saveQualifyingIncome } from "@/lib/income-tax/settings";
import { submitQuarterlyUpdate } from "@/lib/income-tax/submit";
import { refreshItsaCalculation, triggerItsaCalculation } from "@/lib/income-tax/calculations";
import { addBroughtForwardLoss, makeFinalDeclaration, saveAnnualFigures, sendAnnualSummary } from "@/lib/income-tax/year-end";

const PATHS = ["/income-tax", "/deadlines", "/settings/hmrc"];
const NOT_SOLE_TRADER = { ok: false as const, error: ITSA_SKIP_MESSAGES.not_sole_trader };

/** Save the owner's National Insurance number (roadmap item 19). Admins only, as it decides whose tax Alfa reads. */
export async function saveNinoAction(nino: string) {
  return mutate(
    "tax:connect",
    async ({ companyId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      const result = await saveNino(companyId, nino);
      // The number itself stays out of the audit log.
      return result.ok ? { ok: true } : result;
    },
    { paths: PATHS, audit: { action: "income_tax.nino_saved", entityType: "company" } },
  );
}

/** Save the income given for the Making Tax Digital in-scope check. */
export async function saveQualifyingIncomeAction(values: Record<string, string>) {
  return mutate(
    "tax:prepare",
    async ({ companyId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      return saveQualifyingIncome(companyId, values);
    },
    { paths: PATHS, audit: { action: "income_tax.mtd_check_saved", entityType: "company" } },
  );
}

/** Fetch the owner's businesses and Income Tax dates from HMRC now, rather than waiting for the daily check. */
export async function syncItsaAction() {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId }) => {
      try {
        const result = await syncItsaFromHmrc({
          companyId,
          fraud: await hmrcClientContext(localUserId),
          actorUserId: localUserId,
        });
        return result.ok ? { ok: true } : { ok: false, error: ITSA_SKIP_MESSAGES[result.reason] };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        if (e instanceof HmrcApiError) return { ok: false, error: itsaErrorMessage(e) };
        throw e;
      }
    },
    { paths: PATHS },
  );
}

/** Choose which of the owner's self-employments these books are for, then fetch its quarterly updates. */
export async function linkItsaBusinessAction(businessId: string) {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId }) => {
      if (!(await linkItsaBusiness(companyId, businessId))) {
        return { ok: false, error: "HMRC doesn't list that as one of your self-employments." };
      }
      try {
        const result = await syncItsaFromHmrc({
          companyId,
          fraud: await hmrcClientContext(localUserId),
          actorUserId: localUserId,
        });
        if (!result.ok) return { ok: false, error: `Saved, but ${ITSA_SKIP_MESSAGES[result.reason]}` };
      } catch (e) {
        // The choice is saved either way; say why HMRC's dates didn't follow.
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: `Saved, but ${e.message}` };
        if (e instanceof HmrcApiError) return { ok: false, error: `Saved, but ${itsaErrorMessage(e)}` };
        throw e;
      }
      return { ok: true };
    },
    { paths: PATHS, audit: { action: "income_tax.business_linked", entityType: "company", meta: { businessId } } },
  );
}

/**
 * Save where each expense category goes in quarterly updates. Anyone who
 * prepares returns, the accountant included, can set these.
 */
export async function saveItsaCategoryMappingsAction(entries: MappingInput[]) {
  return mutate(
    "tax:prepare",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      const result = await saveCategoryMappings(companyId, localUserId, entries);
      return result.ok ? { ok: true } : result;
    },
    {
      paths: ["/income-tax", "/income-tax/categories"],
      audit: { action: "income_tax.categories_saved", entityType: "company", meta: { entries } },
    },
  );
}

/** Send a quarterly update to HMRC. Admins only, as with VAT returns. */
export async function submitQuarterlyUpdateAction(slug: string, expectedBody: unknown) {
  return mutate(
    "tax:submit",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      const result = await submitQuarterlyUpdate({
        companyId,
        userId: localUserId,
        slug,
        expectedBody,
        fraud: await hmrcClientContext(localUserId),
      });
      return result.ok ? { ok: true, id: result.submissionId } : { ok: false, error: result.error };
    },
    { paths: [...PATHS, `/income-tax/${slug}`] },
  );
}

/** Ask HMRC for a fresh tax calculation for a year, on the figures it holds. */
export async function triggerItsaCalculationAction(taxYear: string) {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      if (!/^\d{4}-\d{2}$/.test(taxYear)) return { ok: false, error: "That tax year isn't valid." };
      try {
        const result = await triggerItsaCalculation({
          companyId,
          userId: localUserId,
          taxYear,
          type: "in-year",
          fraud: await hmrcClientContext(localUserId),
        });
        return result.ok ? { ok: true, id: result.calculationId } : { ok: false, error: result.error };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        if (e instanceof HmrcApiError) return { ok: false, error: itsaErrorMessage(e) };
        throw e;
      }
    },
    { paths: PATHS },
  );
}

/**
 * Fetch a calculation HMRC has been working out. `status` says whether it is
 * ready yet, so the page knows to try again a little later.
 */
export async function refreshItsaCalculationAction(
  calculationId: string,
): Promise<{ ok: true; status: "pending" | "ready" } | { ok: false; error: string }> {
  return mutateWide(
    "tax:connect",
    async ({ companyId, localUserId }): Promise<{ ok: true; status: "pending" | "ready" } | { ok: false; error: string }> => {
      try {
        const result = await refreshItsaCalculation({
          companyId,
          userId: localUserId,
          calculationId,
          fraud: await hmrcClientContext(localUserId),
        });
        if (result.status === "not_found") return { ok: false, error: "Alfa has no record of that calculation." };
        return { ok: true, status: result.status };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        if (e instanceof HmrcApiError) return { ok: false, error: itsaErrorMessage(e) };
        throw e;
      }
    },
    { paths: PATHS },
  );
}

const yearPaths = (taxYear: string) => [...PATHS, `/income-tax/year/${taxYear}`];
const validYear = (taxYear: string) => /^\d{4}-\d{2}$/.test(taxYear);

/** Save the year-end adjustments and allowances, or confirm there are none. */
export async function saveAnnualFiguresAction(taxYear: string, values: Record<string, string>, nothingToAdd: boolean) {
  return mutate(
    "tax:prepare",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      return saveAnnualFigures(companyId, localUserId, taxYear, values, nothingToAdd);
    },
    { paths: yearPaths(taxYear), audit: { action: "income_tax.annual_saved", entityType: "company", meta: { taxYear } } },
  );
}

/** Send the year-end adjustments and allowances to HMRC. Admins only. */
export async function sendAnnualSummaryAction(taxYear: string) {
  return mutate(
    "tax:submit",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      if (!validYear(taxYear)) return { ok: false, error: "That tax year isn't valid." };
      try {
        return await sendAnnualSummary({ companyId, userId: localUserId, taxYear, fraud: await hmrcClientContext(localUserId) });
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        throw e;
      }
    },
    { paths: yearPaths(taxYear), audit: { action: "income_tax.annual_sent", entityType: "company", meta: { taxYear } } },
  );
}

/** Tell HMRC about a loss from an earlier year to carry forward. Admins only. */
export async function addBroughtForwardLossAction(taxYearBroughtForwardFrom: string, amount: string, forTaxYear: string) {
  return mutate(
    "tax:submit",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      try {
        return await addBroughtForwardLoss({
          companyId,
          userId: localUserId,
          taxYearBroughtForwardFrom,
          forTaxYear,
          amount,
          fraud: await hmrcClientContext(localUserId),
        });
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        throw e;
      }
    },
    {
      paths: validYear(forTaxYear) ? yearPaths(forTaxYear) : PATHS,
      audit: { action: "income_tax.loss_added", entityType: "company", meta: { taxYearBroughtForwardFrom } },
    },
  );
}

/** Ask HMRC for the calculation to agree to in the final declaration. */
export async function triggerFinalCalculationAction(taxYear: string) {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      if (!validYear(taxYear)) return { ok: false, error: "That tax year isn't valid." };
      try {
        const result = await triggerItsaCalculation({
          companyId,
          userId: localUserId,
          taxYear,
          type: "intent-to-finalise",
          fraud: await hmrcClientContext(localUserId),
        });
        return result.ok ? { ok: true, id: result.calculationId } : { ok: false, error: result.error };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        if (e instanceof HmrcApiError) return { ok: false, error: itsaErrorMessage(e) };
        throw e;
      }
    },
    { paths: yearPaths(taxYear) },
  );
}

/** Make the final declaration for a tax year. Admins only: it is a legal declaration. */
export async function makeFinalDeclarationAction(
  taxYear: string,
  calculationId: string,
  declared: boolean,
  otherIncomeConfirmed: boolean,
) {
  return mutate(
    "tax:submit",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "sole_trader") return NOT_SOLE_TRADER;
      if (!validYear(taxYear)) return { ok: false, error: "That tax year isn't valid." };
      const result = await makeFinalDeclaration({
        companyId,
        userId: localUserId,
        taxYear,
        calculationId,
        declared,
        otherIncomeConfirmed,
        fraud: await hmrcClientContext(localUserId),
      });
      return result.ok ? { ok: true, id: result.submissionId } : { ok: false, error: result.error };
    },
    { paths: [...yearPaths(taxYear), "/deadlines", "/settings/business"] },
  );
}
