import "server-only";
import { homeBasisError, type HomeClaim, type HomeEntity } from "@/lib/expenses/home";
import { mileageOwnerId } from "@/lib/expenses/mileage-claimed";
import { checkPayerInCompany } from "@/lib/expenses/payer";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";

const NO_HOME_CLAIM = { homeMonth: null, homeHours: null, homeWeeks: null, homeWorkerId: null };

type HomeColumns = {
  homeMonth: string | null;
  homeHours: number | null;
  homeWeeks: number | null;
  homeWorkerId: string | null;
};

/**
 * The columns to save for a flat rate use of home claim, with whose it is.
 * uniq_expenses_home_claim allows one per person and month. A sole trader's is
 * the owner's, and uniq_expenses_home_claim_hours allows one a month for the
 * business, because HMRC counts the hours worked at a home once however many
 * people work there.
 */
export async function homeColumns(
  company: { companyId: string; entityType: HomeEntity },
  claim: HomeClaim | null,
  who: { paidByUserId: string | null; postedWorkerId: string | null; fallbackId: string | null },
  saved?: HomeColumns | null,
): Promise<{ ok: true; columns: HomeColumns } | { ok: false; error: string; fieldErrors: Record<string, string> }> {
  if (!claim) return { ok: true, columns: NO_HOME_CLAIM };
  const basis = homeBasisError(company.entityType, claim, saved);
  if (basis) return { ok: false, error: FORM_FIELD_ERROR_SUMMARY, fieldErrors: basis };

  let workerId: string | null;
  if (company.entityType === "sole_trader") {
    workerId = (await mileageOwnerId(company.companyId)) ?? who.fallbackId;
  } else {
    workerId = who.paidByUserId ?? who.postedWorkerId;
    const known = workerId != null && workerId === saved?.homeWorkerId;
    if (!workerId || (!known && !(await checkPayerInCompany(company.companyId, workerId)).ok)) {
      return {
        ok: false,
        error: FORM_FIELD_ERROR_SUMMARY,
        fieldErrors: { homeWorkerId: "Choose who worked from home" },
      };
    }
  }
  return {
    ok: true,
    columns: { homeMonth: claim.month, homeHours: claim.hours, homeWeeks: claim.weeks, homeWorkerId: workerId },
  };
}

/** The refusal when a save breaks either index, or null for any other error. */
export function homeClaimTaken(
  err: unknown,
): { ok: false; error: string; fieldErrors: Record<string, string> } | null {
  for (let e = err; e instanceof Error; e = e.cause) {
    const constraint = (e as { constraint?: string }).constraint;
    if (constraint?.startsWith("uniq_expenses_home_claim") || e.message.includes("uniq_expenses_home_claim")) {
      const error = "The flat rate has already been claimed for this month. Change that expense instead.";
      return { ok: false, error, fieldErrors: { homeMonth: error } };
    }
  }
  return null;
}
