import type { TaxCode } from "@/lib/tax-codes";
import { todayIsoDate } from "@/lib/dates";

export type RecurringOnGenerate = "draft" | "send";

export type RecurringLineTemplate = {
  description: string;
  quantity: number;
  unitPricePence: number;
  /** Percent 0–100; missing on older templates → treat as 0. */
  vatRate: number;
  /** Missing on templates saved before tax codes and not yet backfilled. */
  taxCode?: TaxCode;
  taxCodeNeedsReview?: boolean;
  /** Line discount percent 0–100; missing on older templates → 0. */
  discountPercent?: number;
};

export const RECURRING_FREQUENCIES = ["monthly", "quarterly", "yearly"] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

/**
 * How often a template repeats. Quarterly and yearly schedules run in the
 * months counted from `anchorMonth` (1–12): quarterly from April runs in
 * January, April, July and October. Monthly schedules ignore it.
 */
export type RecurringCadence = {
  frequency: RecurringFrequency;
  anchorMonth: number | null;
};

export const MONTHLY: RecurringCadence = { frequency: "monthly", anchorMonth: null };

export function frequencyMonths(frequency: RecurringFrequency): 1 | 3 | 12 {
  return frequency === "yearly" ? 12 : frequency === "quarterly" ? 3 : 1;
}

/** Reads a stored frequency, treating anything unknown as monthly. */
export function toFrequency(value: string | null | undefined): RecurringFrequency {
  return value === "quarterly" || value === "yearly" ? value : "monthly";
}

/**
 * The anchor month in its simplest form: quarterly schedules keep 1–3 (the
 * earliest of their months in the year), yearly keep 1–12, monthly keep none.
 * Picking April or January for a quarterly schedule gives the same months.
 */
export function canonicalAnchorMonth(
  frequency: RecurringFrequency,
  anchorMonth: number | null,
): number | null {
  if (frequency === "monthly" || anchorMonth == null) return null;
  return frequency === "quarterly" ? ((anchorMonth - 1) % 3) + 1 : anchorMonth;
}

/** Months since year 0, so month arithmetic is plain subtraction. */
function monthIndex(iso: string): number {
  return Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
}

function isoForMonth(index: number, day: number): string {
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The month (as a month index) that starts the schedule period containing
 * `index`. A period is one month, one quarter or one year counted from the
 * anchor month. Every period length divides 12, so whole years don't shift it.
 */
function periodStart(index: number, cadence: RecurringCadence): number {
  const n = frequencyMonths(cadence.frequency);
  if (n === 1) return index;
  const anchor = Math.min(12, Math.max(1, cadence.anchorMonth ?? 1)) - 1;
  return index - ((((index - anchor) % n) + n) % n);
}

/** Whether the schedule runs in the month of `iso`. */
export function isScheduledMonth(iso: string, cadence: RecurringCadence): boolean {
  const index = monthIndex(iso);
  return periodStart(index, cadence) === index;
}

/**
 * Whether an invoice was already generated in the period containing `today`:
 * the same month, quarter or year of the schedule. Stops a second invoice
 * for the same period, from the daily run or from Generate now.
 */
export function generatedThisPeriod(
  today: string,
  lastGeneratedAt: Date | null,
  cadence: RecurringCadence = MONTHLY,
): boolean {
  if (!lastGeneratedAt) return false;
  const last = periodStart(monthIndex(todayIsoDate(lastGeneratedAt)), cadence);
  return last === periodStart(monthIndex(today), cadence);
}

/** "this month", "this quarter" or "this year", for messages about the period. */
export function periodPhrase(frequency: RecurringFrequency): string {
  return frequency === "yearly" ? "this year" : frequency === "quarterly" ? "this quarter" : "this month";
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function ordinal(n: number): string {
  const suffix = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
  return `${n}${suffix}`;
}

/** The months a schedule runs in, e.g. "January, April, July and October". */
export function scheduledMonthNames(cadence: RecurringCadence): string[] {
  const n = frequencyMonths(cadence.frequency);
  if (n === 1) return [];
  const anchor = Math.min(12, Math.max(1, cadence.anchorMonth ?? 1)) - 1;
  const months: number[] = [];
  for (let m = anchor % n; m < 12; m += n) months.push(m);
  return months.map((m) => MONTH_NAMES[m]!);
}

/**
 * Plain description of a schedule: "On the 1st of each month",
 * "On the 15th of January, April, July and October", "On the 1st of March each year".
 */
export function describeSchedule(dayOfMonth: number, cadence: RecurringCadence): string {
  const day = ordinal(dayOfMonth);
  if (cadence.frequency === "monthly") return `On the ${day} of each month`;
  const names = scheduledMonthNames(cadence);
  if (cadence.frequency === "yearly") return `On the ${day} of ${names[0]} each year`;
  return `On the ${day} of ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Short label for lists: "Monthly on the 1st", "Every 3 months on the 15th", "Yearly on 1 March". */
export function shortScheduleLabel(dayOfMonth: number, cadence: RecurringCadence): string {
  if (cadence.frequency === "yearly") {
    return `Yearly on ${dayOfMonth} ${scheduledMonthNames(cadence)[0]}`;
  }
  const day = ordinal(dayOfMonth);
  return cadence.frequency === "quarterly" ? `Every 3 months on the ${day}` : `Monthly on the ${day}`;
}

/**
 * Next calendar date (YYYY-MM-DD) this template should run: the first
 * scheduled month, on dayOfMonth (1–28), that is today or later and whose
 * period hasn't had an invoice yet. Monthly unless a cadence is given.
 */
export function computeNextRunOn(
  dayOfMonth: number,
  today: string = todayIsoDate(),
  lastGeneratedAt: Date | null = null,
  cadence: RecurringCadence = MONTHLY,
): string {
  const day = Math.min(28, Math.max(1, Math.floor(dayOfMonth)));
  const start = monthIndex(today);
  const lastPeriod = lastGeneratedAt
    ? periodStart(monthIndex(todayIsoDate(lastGeneratedAt)), cadence)
    : null;
  // A yearly schedule finds its month within two years.
  for (let index = start; index <= start + 24; index++) {
    if (periodStart(index, cadence) !== index) continue;
    const candidate = isoForMonth(index, day);
    if (candidate < today) continue;
    if (lastPeriod === index) continue;
    return candidate;
  }
  // Unreachable: a scheduled month always falls within 24 months.
  return isoForMonth(start + 1, day);
}

/** Whether the schedule should stop based on ends_on / max_occurrences. */
export function isRecurringExhausted(params: {
  today: string;
  endsOn: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
}): boolean {
  if (params.endsOn && params.endsOn < params.today) return true;
  if (
    params.maxOccurrences != null &&
    params.occurrenceCount >= params.maxOccurrences
  ) {
    return true;
  }
  return false;
}

/** After a successful generate, whether to auto-disable the template. */
export function shouldDisableAfterGenerate(params: {
  nextRunOn: string;
  endsOn: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
}): boolean {
  if (
    params.maxOccurrences != null &&
    params.occurrenceCount >= params.maxOccurrences
  ) {
    return true;
  }
  if (params.endsOn && params.nextRunOn > params.endsOn) return true;
  return false;
}
