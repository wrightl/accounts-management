/**
 * Making Tax Digital for Income Tax rules that don't need the database
 * (roadmap item 19, PR 1): National Insurance numbers, tax years, whether
 * and from when MTD applies to a sole trader, and the standard quarterly
 * update dates.
 */

/** HMRC's own pattern for a National Insurance number, from its Income Tax APIs. */
const NINO_PATTERN = /^((?!(BG|GB|KN|NK|NT|TN|ZZ)|(D|F|I|Q|U|V)[A-Z]|[A-Z](D|F|I|O|Q|U|V))[A-Z]{2})[0-9]{6}[A-D]$/;

/** "ab 12 34 56 c" to "AB123456C". */
export function normaliseNino(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/** Whether a National Insurance number, once normalised, is one HMRC would accept. */
export function isValidNino(value: string): boolean {
  return NINO_PATTERN.test(normaliseNino(value));
}

/** "AB123456C" shown as "AB ** ** 56 C", enough to recognise it without showing it all. */
export function maskNino(nino: string): string {
  const n = normaliseNino(nino);
  return `${n.slice(0, 2)} ** ** ${n.slice(6, 8)} ${n.slice(8)}`.trimEnd();
}

/** HMRC's pattern for an income source id, such as "XAIS12345678910". */
export const BUSINESS_ID_PATTERN = /^X[a-zA-Z0-9]IS[0-9]{11}$/;

/** The tax year a date falls in, as HMRC writes it: "2026-27" runs 6 April 2026 to 5 April 2027. */
export function taxYearOf(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const start = iso.slice(5) >= "04-06" ? year : year - 1;
  return taxYearLabel(start);
}

/** The last tax year to have finished by `today`: "2025-26" on 28 November 2026. */
export function lastFinishedTaxYear(today: string): string {
  return taxYearLabel(Number(taxYearOf(today).slice(0, 4)) - 1);
}

/** "2026-27" for the tax year starting 6 April 2026. */
export function taxYearLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** The calendar year a tax year starts in: 2026 for "2026-27". */
export function taxYearStartYear(taxYear: string): number {
  return Number(taxYear.slice(0, 4));
}

export function taxYearStart(taxYear: string): string {
  return `${taxYearStartYear(taxYear)}-04-06`;
}

export function taxYearEnd(taxYear: string): string {
  return `${taxYearStartYear(taxYear) + 1}-04-05`;
}

/** "2026-27" shown as "2026 to 2027", as GOV.UK writes it. */
export function taxYearWords(taxYear: string): string {
  const start = taxYearStartYear(taxYear);
  return `${start} to ${start + 1}`;
}

/**
 * When MTD for Income Tax starts for someone whose qualifying income in a tax
 * year is over the threshold: the threshold and the April it starts from. The
 * test year is two years before: income in 2025-26 decides April 2027.
 * HMRC's thresholds are £50,000 from April 2026, £30,000 from April 2027 and
 * £20,000 from April 2028 on.
 */
export function mtdThreshold(testYear: string): { thresholdPence: number; startsOn: string } | null {
  const start = taxYearStartYear(testYear);
  if (start < 2024) return null;
  const thresholdPence = start === 2024 ? 5_000_000 : start === 2025 ? 3_000_000 : 2_000_000;
  return { thresholdPence, startsOn: `${start + 2}-04-06` };
}

/**
 * The tax years whose income decides when MTD starts: from the first (2024-25)
 * to the current one, whose income so far is only an estimate.
 */
export function mtdTestYears(today: string): string[] {
  const latest = taxYearStartYear(taxYearOf(today));
  const years: string[] = [];
  for (let y = 2024; y <= Math.max(latest, 2024); y++) years.push(taxYearLabel(y));
  return years;
}

export type MtdCheck =
  /** MTD applies from `startsOn`, because income in `testYear` was over the threshold. */
  | { status: "required"; startsOn: string; testYear: string; incomePence: number; thresholdPence: number }
  /** Income was under the threshold in every year given. */
  | { status: "not_yet"; checkedYears: string[] }
  /** No income given yet. */
  | { status: "unknown" };

/**
 * Whether and from when MTD for Income Tax applies, from qualifying income
 * (self-employment and property income before expenses) by tax year. The
 * earliest year over its threshold decides. HMRC makes the final decision
 * from the tax return it holds, and some people are exempt, so this is a
 * guide, not HMRC's answer.
 */
export function checkMtdForIncomeTax(income: Record<string, number> | null | undefined): MtdCheck {
  const years = Object.keys(income ?? {})
    .filter((y) => /^\d{4}-\d{2}$/.test(y) && mtdThreshold(y))
    .sort();
  if (!income || years.length === 0) return { status: "unknown" };
  for (const testYear of years) {
    const rule = mtdThreshold(testYear)!;
    const incomePence = income[testYear]!;
    if (incomePence > rule.thresholdPence) {
      return { status: "required", startsOn: rule.startsOn, testYear, incomePence, thresholdPence: rule.thresholdPence };
    }
  }
  return { status: "not_yet", checkedYears: years };
}

export interface QuarterlyPeriod {
  taxYear: string;
  /** 1 to 4. */
  quarter: number;
  /** Updates are cumulative, so every period starts on 6 April. */
  periodStart: string;
  periodEnd: string;
  dueDate: string;
}

/**
 * The standard quarterly update periods for a tax year: to 5 July, 5 October,
 * 5 January and 5 April, each due on the 7th of the month after. (Someone who
 * has chosen calendar quarters has periods to the month end instead; HMRC's
 * obligations show those once Alfa is connected.)
 */
export function quarterlyPeriods(taxYear: string): QuarterlyPeriod[] {
  const y = taxYearStartYear(taxYear);
  const ends: Array<[string, string]> = [
    [`${y}-07-05`, `${y}-08-07`],
    [`${y}-10-05`, `${y}-11-07`],
    [`${y + 1}-01-05`, `${y + 1}-02-07`],
    [`${y + 1}-04-05`, `${y + 1}-05-07`],
  ];
  return ends.map(([periodEnd, dueDate], i) => ({
    taxYear,
    quarter: i + 1,
    periodStart: taxYearStart(taxYear),
    periodEnd,
    dueDate,
  }));
}

/** The final declaration for a tax year is due on 31 January after it ends. */
export function finalDeclarationDueDate(taxYear: string): string {
  return `${taxYearStartYear(taxYear) + 2}-01-31`;
}

/** Pounds as typed ("32,500" or "32500.50") to pence; null when it isn't a sum of money. */
export function poundsInputToPence(value: string): number | null {
  const cleaned = value.replace(/[£,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}
