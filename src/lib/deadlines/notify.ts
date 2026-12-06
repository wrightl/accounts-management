import "server-only";
import { isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { reminderText, startByDate } from "@/lib/deadlines/effort";
import { getUpcomingDeadlines } from "@/lib/deadlines/queries";
import { remindToday } from "@/lib/deadlines/reminder-steps";
import { loadReminderSnoozes, loadReminderStepsFor } from "@/lib/deadlines/reminders";
import { notifyUsers, resolveRecipientIds } from "@/lib/notifications/create";
import { getEventDefinition } from "@/lib/notifications/types";

/** Far enough ahead for the earliest choice (14 days) and the longest start-by lead. */
const REMINDER_HORIZON_DAYS = 45;

/** The page a reminder opens: what to do, with Remind me tomorrow and next Monday. */
export function reminderHref(kind: string, dueDate: string): string {
  return `/deadlines/reminder?d=${kind}:${dueDate}`;
}

/**
 * Remind each person of open deadlines on the days they chose (by default 14
 * and 3 days before, and the start-by day), or the day they snoozed one to.
 * A reminder goes once a day at most for each deadline: the key is the
 * deadline and how many days are left, so a second run of the job sends
 * nothing.
 */
export async function scanUpcomingDeadlines(today: string = todayIsoDate()): Promise<number> {
  const rows = await getDb()
    .select({ id: companies.id })
    .from(companies)
    .where(isNull(companies.suspendedAt));
  const roles = getEventDefinition("deadline.upcoming")?.defaultRoles ?? [];

  let created = 0;
  for (const company of rows) {
    const upcoming = (await getUpcomingDeadlines(company.id, REMINDER_HORIZON_DAYS, today)).filter(
      (d) => d.daysLeft >= 0,
    );
    if (upcoming.length === 0) continue;
    const people = await resolveRecipientIds(company.id, roles);
    if (people.length === 0) continue;
    const [steps, snoozedUntil] = await Promise.all([
      loadReminderStepsFor(company.id, people),
      loadReminderSnoozes(company.id, today),
    ]);

    for (const d of upcoming) {
      const startBy = startByDate(d.kind, d.dueDate);
      const to = people.filter((userId) =>
        remindToday({
          steps: steps.get(userId)!,
          daysLeft: d.daysLeft,
          startBy,
          today,
          snoozedUntil: snoozedUntil(userId, d.kind, d.dueDate),
        }),
      );
      if (to.length === 0) continue;
      const { title, body } = reminderText(d, today);
      const result = await notifyUsers(to, {
        companyId: company.id,
        type: "deadline.upcoming",
        title,
        body,
        emailBody: `${body}\n\nNot now? Open it to be reminded tomorrow or next Monday instead.`,
        href: reminderHref(d.kind, d.dueDate),
        entityType: "deadline",
        entityId: null,
        dedupeKey: `deadline.upcoming:${company.id}:${d.kind}:${d.dueDate}:${d.daysLeft}`,
        // The job is a serverless function: wait for the emails so it can't stop first.
        awaitEmail: true,
      });
      created += result.created;
    }
  }
  return created;
}
