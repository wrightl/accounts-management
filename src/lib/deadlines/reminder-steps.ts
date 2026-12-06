/** Days before a deadline someone can choose to be reminded; 0 is the day itself. */
export const REMINDER_DAY_CHOICES = [14, 7, 3, 1, 0] as const;

export type DeadlineReminderSteps = {
  /** Days before the due date, from {@link REMINDER_DAY_CHOICES}. */
  days: number[];
  /** Also remind on the start-by day. */
  startBy: boolean;
};

/** Until someone chooses: 14 and 3 days before, as before, and on the start-by day. */
export const DEFAULT_REMINDER_STEPS: DeadlineReminderSteps = { days: [14, 3], startBy: true };

export function reminderDayLabel(days: number): string {
  if (days === 0) return "On the day";
  if (days === 1) return "1 day before";
  return `${days} days before`;
}

/** Stored steps, or the defaults when none were saved or they don't parse. */
export function parseReminderSteps(raw: unknown): DeadlineReminderSteps {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_REMINDER_STEPS;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.days) || typeof r.startBy !== "boolean") return DEFAULT_REMINDER_STEPS;
  const days = (REMINDER_DAY_CHOICES as readonly number[]).filter((d) => (r.days as unknown[]).includes(d));
  return { days, startBy: r.startBy };
}

/**
 * Whether to remind someone of a deadline today: on one of their chosen days,
 * or the start-by day if they chose it. A snooze holds the reminders back
 * until its day, then reminds on that day whatever their choices.
 */
export function remindToday(params: {
  steps: DeadlineReminderSteps;
  daysLeft: number;
  startBy: string;
  today: string;
  snoozedUntil?: string | null;
}): boolean {
  const { steps, daysLeft, startBy, today, snoozedUntil } = params;
  if (daysLeft < 0) return false;
  if (snoozedUntil && snoozedUntil > today) return false;
  if (snoozedUntil === today) return true;
  return steps.days.includes(daysLeft) || (steps.startBy && startBy === today);
}
