import { todayIsoDate } from "@/lib/dates";
import { MILEAGE_CATEGORY } from "@/lib/expenses/categories";

/**
 * HMRC's rate per business mile for cars and vans, for the first 10,000 miles
 * in a tax year, from the date each rate starts. The same rate is the
 * simplified expenses rate for sole traders and the tax-free mileage allowance
 * a company can pay a director or employee. Newest first; add a row when HMRC
 * changes it.
 *
 * https://www.gov.uk/simpler-income-tax-simplified-expenses/vehicles-
 * https://www.gov.uk/expenses-and-benefits-business-travel-mileage/rules-for-tax
 */
export const HMRC_MILEAGE_RATES: ReadonlyArray<{ from: string; pence: number }> = [
  { from: "2026-04-06", pence: 55 },
  { from: "0000-01-01", pence: 45 },
];

/** HMRC's rate for a journey on `date` (YYYY-MM-DD), or today when there is no date. */
export function hmrcMileageRatePence(date?: string | null): number {
  const on = date || todayIsoDate();
  return (HMRC_MILEAGE_RATES.find((r) => on >= r.from) ?? HMRC_MILEAGE_RATES.at(-1)!).pence;
}

/** How a business sets the rate on its mileage claims. */
export interface MileagePolicy {
  /**
   * Sole traders claim simplified expenses, which must use HMRC's rate.
   * Companies pay an allowance, and may choose to pay a different rate.
   */
  rateEditable: boolean;
  /** A company's own lower rate, used while it is below HMRC's; null for HMRC's rate. */
  lowerRatePence: number | null;
}

export function mileagePolicyOf(company: {
  entityType: "limited_company" | "sole_trader";
  defaultMileageRatePence: number | null;
}): MileagePolicy {
  if (company.entityType === "sole_trader") return { rateEditable: false, lowerRatePence: null };
  return { rateEditable: true, lowerRatePence: company.defaultMileageRatePence };
}

/** The rate to fill in for a new claim for a journey on `date`. */
export function suggestedMileageRatePence(policy: MileagePolicy, date?: string | null): number {
  const hmrc = hmrcMileageRatePence(date);
  return policy.lowerRatePence != null && policy.lowerRatePence < hmrc ? policy.lowerRatePence : hmrc;
}

/**
 * The rate a claim is saved at. A company's claim keeps the rate it was given.
 * A sole trader's claim uses HMRC's rate for the journey date, except that an
 * existing claim whose miles and date haven't changed keeps its saved rate, so
 * editing something else never changes an amount without anyone asking.
 */
export function mileageRateToStore(
  policy: MileagePolicy,
  claim: { date: string | null; miles: number; postedRatePence: number | null },
  existing?: { date: string | null; miles: number | null; ratePence: number | null } | null,
): number {
  if (policy.rateEditable) {
    return claim.postedRatePence ?? suggestedMileageRatePence(policy, claim.date);
  }
  if (
    existing?.ratePence != null &&
    existing.miles === Math.round(claim.miles) &&
    existing.date === claim.date &&
    claim.postedRatePence === existing.ratePence
  ) {
    return existing.ratePence;
  }
  return hmrcMileageRatePence(claim.date);
}

export function mileageAmountPence(miles: number, ratePence: number): number {
  if (miles <= 0 || ratePence <= 0) {
    throw new Error("Miles and rate must be positive");
  }
  return Math.round(miles * ratePence);
}

export function formatMileageSuffix(miles: number, ratePence: number): string {
  return `(${miles} miles @ ${ratePence}p/mi)`;
}

/** Description with the mileage suffix, replacing an earlier suffix rather than adding a second. */
export function appendMileageDescription(
  base: string,
  miles: number,
  ratePence: number,
): string {
  const suffix = formatMileageSuffix(miles, ratePence);
  const stripped = base.replace(/\s*\(\d+ miles @ \d+p\/mi\)\s*$/, "").trim();
  return `${stripped} ${suffix}`.trim();
}

/**
 * A parsed expense with its mileage rate and amount set by the business's
 * policy, filed as Mileage. Anything that isn't a mileage claim comes back
 * unchanged.
 */
export function withMileagePolicy<
  T extends {
    useMileage: boolean;
    spentAt?: string | null;
    mileageMiles: number | null;
    mileageRatePence: number | null;
    amountPence: number;
    resolvedMileageMiles: number | null;
    resolvedMileageRatePence: number | null;
  },
>(
  data: T,
  policy: MileagePolicy,
  existing?: { date: string | null; miles: number | null; ratePence: number | null } | null,
): T {
  if (!data.useMileage || data.resolvedMileageMiles == null) return data;
  const miles = data.mileageMiles ?? data.resolvedMileageMiles;
  const rate = mileageRateToStore(
    policy,
    { date: data.spentAt || null, miles, postedRatePence: data.mileageRatePence },
    existing,
  );
  return {
    ...data,
    // Every mileage claim is filed as Mileage, which keeps it apart from
    // actual vehicle costs (a sole trader can't claim both for one vehicle).
    ...("category" in data ? { category: MILEAGE_CATEGORY } : {}),
    resolvedMileageRatePence: rate,
    amountPence: mileageAmountPence(miles, rate),
  };
}
