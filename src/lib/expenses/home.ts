import { todayIsoDate } from "@/lib/dates";
import type { ExpenseCategory } from "@/lib/expenses/categories";

/**
 * HMRC's flat rates for working from home.
 *
 * A sole trader's depends on the hours worked at home in the month:
 * https://www.gov.uk/simpler-income-tax-simplified-expenses/working-from-home
 * A company can pay a director or employee an allowance, free of tax:
 * https://www.gov.uk/expenses-and-benefits-homeworking
 */
export const HOME_CATEGORY: ExpenseCategory = "Use of home";

/** Sole traders: pence a month from this many hours. Highest first. */
const HOURS_BANDS = [
  { from: 101, pence: 26_00 },
  { from: 51, pence: 18_00 },
  { from: 25, pence: 10_00 },
] as const;
const MIN_HOURS = 25;
/** The hours in a 31 day month. */
const MAX_HOURS = 744;

const COMPANY_WEEK_PENCE = 6_00;
const COMPANY_MONTH_PENCE = 26_00;
/** A fifth week would come to more than the monthly rate. */
export const MAX_HOME_WEEKS = 4;
/** When each flat rate began, as the first month it covers. Before 6 April 2020 a company could pay £4 a week. */
const FIRST_MONTH = { hours: "2013-04", weeks: "2020-05", month: "2020-05" } as const;

/** What the rate is worked out from: hours (sole traders), or weeks or the whole month (companies). */
export const HOME_BASES = ["hours", "weeks", "month"] as const;
export type HomeBasis = (typeof HOME_BASES)[number];

export type HomeClaim = {
  /** The first day of the month claimed for. */
  month: string;
  /** Hours worked at home in the month. Null on a company's allowance. */
  hours: number | null;
  /** Weeks worked at home, or null on a company's allowance for the whole month. */
  weeks: number | null;
};

export type HomePosted = {
  basis: HomeBasis;
  /** YYYY-MM */
  month: string;
  hours: number | null;
  weeks: number | null;
};

export type HomeResult =
  | { ok: true; claim: HomeClaim; amountPence: number }
  | { ok: false; fieldErrors: Record<string, string> };

/** Check what was entered and work out the amount. */
export function priceHomeClaim(posted: HomePosted, today: string = todayIsoDate()): HomeResult {
  const { basis, month } = posted;
  const fail = (field: string, message: string): HomeResult => ({ ok: false, fieldErrors: { [field]: message } });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail("homeMonth", "Choose the month");
  if (month > today.slice(0, 7)) return fail("homeMonth", "Choose a month that has started");
  if (month < FIRST_MONTH[basis]) {
    return fail("homeMonth", "This flat rate didn't apply yet. Enter your actual costs instead.");
  }
  const first = `${month}-01`;
  if (basis === "hours") {
    const hours = posted.hours;
    if (hours == null || !Number.isInteger(hours) || hours < 0 || hours > MAX_HOURS) {
      return fail("homeHours", "Enter the hours worked at home, as a whole number");
    }
    const band = HOURS_BANDS.find((b) => hours >= b.from);
    if (!band) return fail("homeHours", `HMRC's flat rate starts at ${MIN_HOURS} hours in the month`);
    return { ok: true, claim: { month: first, hours, weeks: null }, amountPence: band.pence };
  }
  if (basis === "weeks") {
    const weeks = posted.weeks;
    if (weeks == null || !Number.isInteger(weeks) || weeks < 1 || weeks > MAX_HOME_WEEKS) {
      return fail("homeWeeks", `Enter 1 to ${MAX_HOME_WEEKS} weeks, or choose the whole month`);
    }
    return { ok: true, claim: { month: first, hours: null, weeks }, amountPence: weeks * COMPANY_WEEK_PENCE };
  }
  return { ok: true, claim: { month: first, hours: null, weeks: null }, amountPence: COMPANY_MONTH_PENCE };
}

export type HomeEntity = "limited_company" | "sole_trader";

/**
 * Why this business can't use the flat rate claimed, or null when it can. A
 * claim saved before the business changed type can still be kept as it was.
 */
export function homeBasisError(
  entityType: HomeEntity,
  claim: HomeClaim,
  saved?: { homeMonth: string | null; homeHours: number | null } | null,
): Record<string, string> | null {
  const byHours = claim.hours != null;
  if (byHours === (entityType === "sole_trader")) return null;
  if (saved?.homeMonth && (saved.homeHours != null) === byHours) return null;
  return byHours
    ? { homeHours: "A limited company's allowance goes by weeks or the whole month, not hours" }
    : { homeHours: "Enter the hours worked at home, as a whole number" };
}

/** The date a claim for a month belongs on: its last day, or today while the month is still running. */
export function homeClaimDate(month: string, today: string = todayIsoDate()): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
  return last < today ? last : today;
}

/** "June 2026, 60 hours", for lists and the year-end pack. */
export function homeClaimText(claim: HomeClaim): string {
  const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${claim.month}T00:00:00Z`),
  );
  if (claim.hours != null) return `${month}, ${claim.hours} hours`;
  if (claim.weeks != null) return `${month}, ${claim.weeks} ${claim.weeks === 1 ? "week" : "weeks"}`;
  return `${month}, whole month`;
}

/** The claim saved on an expense, or null when it isn't a flat rate one. */
export function savedHomeClaim(e: {
  homeMonth?: string | null;
  homeHours?: number | null;
  homeWeeks?: number | null;
}): HomeClaim | null {
  return e.homeMonth ? { month: e.homeMonth, hours: e.homeHours ?? null, weeks: e.homeWeeks ?? null } : null;
}
