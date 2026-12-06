import { addDays } from "@/lib/ledger/corporation-tax";
import type { DeadlineKind } from "@/lib/deadlines/calc";

/**
 * Roughly how long each deadline takes to do, and how many days before it's
 * due to start, so there is time for a question to the accountant or a
 * payment to clear. Reminders and the calendar feed both use these, so they
 * always give the same dates.
 */
export const DEADLINE_EFFORT: Record<DeadlineKind, { minutes: number; startDaysBefore: number }> = {
  confirmation_statement: { minutes: 15, startDaysBefore: 7 },
  annual_accounts: { minutes: 180, startDaysBefore: 30 },
  ct_payment: { minutes: 10, startDaysBefore: 3 },
  ct600: { minutes: 120, startDaysBefore: 30 },
  vat_return: { minutes: 30, startDaysBefore: 5 },
  itsa_quarterly: { minutes: 30, startDaysBefore: 5 },
  self_assessment: { minutes: 120, startDaysBefore: 21 },
  payment_on_account: { minutes: 10, startDaysBefore: 3 },
};

/** Days from Monday (0) to Sunday (6) for an ISO date. */
function weekdayIndex(iso: string): number {
  return (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/**
 * The day to start by: the lead time before the due date, moved back to the
 * Friday when it falls at a weekend.
 */
export function startByDate(kind: DeadlineKind, dueDate: string): string {
  const start = addDays(dueDate, -DEADLINE_EFFORT[kind].startDaysBefore);
  const day = weekdayIndex(start);
  return day >= 5 ? addDays(start, 4 - day) : start;
}

/** "about 30 minutes", "about 2 hours". */
export function effortLabel(kind: DeadlineKind): string {
  const { minutes } = DEADLINE_EFFORT[kind];
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = minutes / 60;
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mon 2 Feb", with the year when it isn't the year of `today`. */
export function shortDay(iso: string, today?: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const text = `${WEEKDAYS[weekdayIndex(iso)]} ${day} ${MONTHS[month - 1]}`;
  return !today || today.slice(0, 4) === iso.slice(0, 4) ? text : `${text} ${year}`;
}

/** The next Monday after `today` (a week on when today is a Monday). */
export function nextMonday(today: string): string {
  return addDays(today, 7 - weekdayIndex(today));
}

/**
 * The reminder's wording: what is due and when, how long it takes and when to
 * start. "VAT return and payment due Sat 7 Feb" and "It takes about 30
 * minutes. Start by Mon 2 Feb."
 */
export function reminderText(
  d: { kind: DeadlineKind; label: string; dueDate: string; period: string | null },
  today: string,
): { title: string; body: string } {
  const start = startByDate(d.kind, d.dueDate);
  const title = d.dueDate === today ? `${d.label} due today` : `${d.label} due ${shortDay(d.dueDate, today)}`;
  const when =
    start > today
      ? `Start by ${shortDay(start, today)}.`
      : start === today
        ? "Start today."
        : d.dueDate === today
          ? "Do it today."
          : "Best to start now.";
  const body = [`It takes ${effortLabel(d.kind)}. ${when}`, d.period].filter(Boolean).join(" ");
  return { title, body };
}

/** Where each deadline gets done; the rest are on the deadlines page. */
export const DEADLINE_HREF: Partial<Record<DeadlineKind, string>> = {
  vat_return: "/vat-returns",
  itsa_quarterly: "/income-tax",
  self_assessment: "/income-tax",
  payment_on_account: "/income-tax",
  ct_payment: "/reserves",
};
