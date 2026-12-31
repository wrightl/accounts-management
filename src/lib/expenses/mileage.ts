import { todayIsoDate } from "@/lib/dates";
import { MILEAGE_CATEGORY } from "@/lib/expenses/categories";
import { taxYearOf, taxYearStartYear } from "@/lib/income-tax/mtd";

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

export const VEHICLE_TYPES = ["car_or_van", "motorcycle", "bicycle"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_LABELS: Record<VehicleType, string> = {
  car_or_van: "Car or van",
  motorcycle: "Motorcycle",
  bicycle: "Bicycle",
};

/** The saved vehicle, or a car or van where a claim doesn't say. */
export function vehicleTypeOf(value: string | null | undefined): VehicleType {
  return VEHICLE_TYPES.find((v) => v === value) ?? "car_or_van";
}

/** One rate for every mile, however many. Bicycles are an employee allowance only. */
const FLAT_RATE_PENCE = { motorcycle: 24, bicycle: 20 } as const;

/** Car and van miles a person can claim at the full rate in a tax year. */
export const FULL_RATE_MILES = 10_000;
/** HMRC's rate for each car or van mile after that. */
export const LOWER_RATE_PENCE = 25;

/** HMRC's rate for a journey on `date` (YYYY-MM-DD), or today when there is no date, before the 10,000 mile limit. */
export function hmrcMileageRatePence(date?: string | null, vehicle: VehicleType = "car_or_van"): number {
  if (vehicle !== "car_or_van") return FLAT_RATE_PENCE[vehicle];
  const on = date || todayIsoDate();
  return (HMRC_MILEAGE_RATES.find((r) => on >= r.from) ?? HMRC_MILEAGE_RATES.at(-1)!).pence;
}

/** The start of the tax year a journey falls in, as a year: 2026 for 2026-27. No date means today. */
export function mileageTaxYear(date?: string | null): number {
  return taxYearStartYear(taxYearOf(date || todayIsoDate()));
}

/** Car and van miles a person has already claimed at the full rate in a tax year. */
export type MileageClaimed = { driverId: string | null; taxYear: number; miles: number };

/** Miles this driver can still claim at the full rate in the journey's tax year. */
export function fullRateMilesLeft(
  claimed: readonly MileageClaimed[],
  driverId: string | null,
  date?: string | null,
): number {
  const year = mileageTaxYear(date);
  const used = claimed
    .filter((c) => c.driverId === driverId && c.taxYear === year)
    .reduce((n, c) => n + c.miles, 0);
  return Math.max(0, FULL_RATE_MILES - used);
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

/** The rate to fill in for a new claim for a journey on `date`, before the 10,000 mile limit. */
export function suggestedMileageRatePence(
  policy: MileagePolicy,
  date?: string | null,
  vehicle: VehicleType = "car_or_van",
): number {
  const hmrc = hmrcMileageRatePence(date, vehicle);
  return policy.lowerRatePence != null && policy.lowerRatePence < hmrc ? policy.lowerRatePence : hmrc;
}

export const BICYCLE_COMPANY_ONLY =
  "Simplified expenses don't cover bicycles. Record what the bicycle cost you instead.";

/** Why this business can't claim mileage for a vehicle, or null when it can. */
export function vehicleError(policy: MileagePolicy, vehicle: VehicleType): string | null {
  return vehicle === "bicycle" && !policy.rateEditable ? BICYCLE_COMPANY_ONLY : null;
}

export interface MileageClaim {
  date: string | null;
  miles: number;
  postedRatePence: number | null;
  vehicle: VehicleType;
  /** From {@link fullRateMilesLeft}, not counting this claim. */
  fullRateMilesLeft: number;
}

/** A claim as it is saved now, to tell whether an edit changes what it's worth. */
export interface SavedMileage {
  date: string | null;
  miles: number | null;
  ratePence: number | null;
  vehicle: VehicleType;
  lowerRateMiles: number | null;
  lowerRatePence: number | null;
  /** The edit leaves the claim with the same person. */
  sameDriver: boolean;
}

export interface MileagePrice {
  ratePence: number;
  /** Miles past the limit, at lowerRatePence; both null when there are none. */
  lowerRateMiles: number | null;
  lowerRatePence: number | null;
  amountPence: number;
}

/**
 * What a mileage claim is worth and how it is saved.
 *
 * - A saved claim whose miles, date, vehicle, person and rate haven't changed
 *   stays exactly as it is, so editing something else never moves an amount.
 * - A sole trader's claim uses HMRC's rate, and a company's uses the rate it
 *   was given or else the suggested one.
 * - Car and van miles past 10,000 in the tax year are at HMRC's lower rate. A
 *   rate a company typed itself, rather than the suggested one, is what it has
 *   chosen to pay, so it applies to every mile.
 */
export function priceMileageClaim(
  policy: MileagePolicy,
  claim: MileageClaim,
  saved?: SavedMileage | null,
): MileagePrice {
  const unchanged =
    saved?.ratePence != null &&
    saved.miles === Math.round(claim.miles) &&
    saved.date === claim.date &&
    saved.vehicle === claim.vehicle &&
    saved.sameDriver &&
    claim.postedRatePence === saved.ratePence;
  if (unchanged) {
    return priced(claim.miles, saved.ratePence!, saved.lowerRateMiles ?? 0, saved.lowerRatePence);
  }

  const suggested = suggestedMileageRatePence(policy, claim.date, claim.vehicle);
  const ratePence = policy.rateEditable ? (claim.postedRatePence ?? suggested) : suggested;
  const limited = claim.vehicle === "car_or_van" && ratePence === suggested && ratePence > LOWER_RATE_PENCE;
  const lowerRateMiles = limited
    ? Math.max(0, Math.round(claim.miles) - Math.max(0, claim.fullRateMilesLeft))
    : 0;
  return priced(claim.miles, ratePence, lowerRateMiles, LOWER_RATE_PENCE);
}

function priced(
  miles: number,
  ratePence: number,
  lowerRateMiles: number,
  lowerRatePence: number | null,
): MileagePrice {
  if (lowerRateMiles <= 0 || lowerRatePence == null) {
    return {
      ratePence,
      lowerRateMiles: null,
      lowerRatePence: null,
      amountPence: mileageAmountPence(miles, ratePence),
    };
  }
  // A claim past the limit is counted in whole miles, which is how it is saved.
  const whole = Math.round(miles);
  return {
    ratePence,
    lowerRateMiles,
    lowerRatePence,
    amountPence: (whole - lowerRateMiles) * ratePence + lowerRateMiles * lowerRatePence,
  };
}

/** The miles at each rate, highest rate first: one part unless the claim crosses the limit. */
export function mileageParts(claim: {
  miles: number;
  ratePence: number;
  lowerRateMiles?: number | null;
  lowerRatePence?: number | null;
}): { miles: number; ratePence: number }[] {
  const lower = claim.lowerRatePence == null ? 0 : (claim.lowerRateMiles ?? 0);
  const parts = [{ miles: claim.miles - lower, ratePence: claim.ratePence }];
  if (lower > 0) parts.push({ miles: lower, ratePence: claim.lowerRatePence! });
  return parts.filter((p) => p.miles > 0);
}

export function mileageAmountPence(miles: number, ratePence: number): number {
  if (miles <= 0 || ratePence <= 0) {
    throw new Error("Miles and rate must be positive");
  }
  return Math.round(miles * ratePence);
}

type Priced = { ratePence: number; lowerRateMiles?: number | null; lowerRatePence?: number | null };

export function formatMileageSuffix(miles: number, price: Priced): string {
  const parts = mileageParts({ miles, ...price });
  if (parts.length === 1) return `(${miles} miles @ ${parts[0]!.ratePence}p/mi)`;
  return `(${miles} miles: ${parts.map((p) => `${p.miles} @ ${p.ratePence}p/mi`).join(", ")})`;
}

/** Description with the mileage suffix, replacing an earlier suffix rather than adding a second. */
export function appendMileageDescription(base: string, miles: number, price: Priced): string {
  const stripped = base
    .replace(/\s*\(\d+ miles(?: @ \d+p\/mi|: \d+ @ \d+p\/mi, \d+ @ \d+p\/mi)\)\s*$/, "")
    .trim();
  return `${stripped} ${formatMileageSuffix(miles, price)}`.trim();
}

/** The mileage columns of an expense that isn't a mileage claim. */
const NOT_MILEAGE = { mileageVehicle: null, lowerRateMiles: null, lowerRatePence: null };

/**
 * A parsed expense with its mileage rates and amount set by the business's
 * policy, filed as Mileage. Anything that isn't a mileage claim keeps its
 * amount and category.
 */
export function withMileagePolicy<
  T extends {
    useMileage: boolean;
    spentAt?: string | null;
    mileageMiles: number | null;
    mileageRatePence: number | null;
    vehicleType?: VehicleType | null;
    amountPence: number;
    resolvedMileageMiles: number | null;
    resolvedMileageRatePence: number | null;
  },
>(
  data: T,
  policy: MileagePolicy,
  milesLeft: number,
  saved?: SavedMileage | null,
): T & { mileageVehicle: VehicleType | null; lowerRateMiles: number | null; lowerRatePence: number | null } {
  if (!data.useMileage || data.resolvedMileageMiles == null) return { ...data, ...NOT_MILEAGE };
  const vehicle = vehicleTypeOf(data.vehicleType);
  const price = priceMileageClaim(
    policy,
    {
      date: data.spentAt || null,
      miles: data.mileageMiles ?? data.resolvedMileageMiles,
      postedRatePence: data.mileageRatePence,
      vehicle,
      fullRateMilesLeft: milesLeft,
    },
    saved,
  );
  return {
    ...data,
    // Every mileage claim is filed as Mileage, which keeps it apart from
    // actual vehicle costs (a sole trader can't claim both for one vehicle).
    ...("category" in data ? { category: MILEAGE_CATEGORY } : {}),
    mileageVehicle: vehicle,
    lowerRateMiles: price.lowerRateMiles,
    lowerRatePence: price.lowerRatePence,
    resolvedMileageRatePence: price.ratePence,
    amountPence: price.amountPence,
  };
}
