import "server-only";
import { and, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { deadlineReminderSnoozes, userNotificationPreferences } from "@/db/schema";
import { parseReminderSteps, type DeadlineReminderSteps } from "@/lib/deadlines/reminder-steps";

/** This person's reminder days in the company, or the defaults. */
export async function loadReminderSteps(userId: string, companyId: string): Promise<DeadlineReminderSteps> {
  const [row] = await getDb()
    .select({ steps: userNotificationPreferences.deadlineReminders })
    .from(userNotificationPreferences)
    .where(and(eq(userNotificationPreferences.userId, userId), eq(userNotificationPreferences.companyId, companyId)))
    .limit(1);
  return parseReminderSteps(row?.steps);
}

/** Reminder days for several people in one company, keyed by user id. */
export async function loadReminderStepsFor(
  companyId: string,
  userIds: string[],
): Promise<Map<string, DeadlineReminderSteps>> {
  const rows = userIds.length
    ? await getDb()
        .select({ userId: userNotificationPreferences.userId, steps: userNotificationPreferences.deadlineReminders })
        .from(userNotificationPreferences)
        .where(
          and(
            eq(userNotificationPreferences.companyId, companyId),
            inArray(userNotificationPreferences.userId, userIds),
          ),
        )
    : [];
  const stored = new Map(rows.map((r) => [r.userId, r.steps]));
  return new Map(userIds.map((id) => [id, parseReminderSteps(stored.get(id))]));
}

export async function saveReminderSteps(
  userId: string,
  companyId: string,
  steps: DeadlineReminderSteps,
): Promise<void> {
  await getDb()
    .insert(userNotificationPreferences)
    .values({ userId, companyId, deadlineReminders: steps, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [userNotificationPreferences.userId, userNotificationPreferences.companyId],
      set: { deadlineReminders: steps, updatedAt: new Date() },
    });
}

function snoozeKey(userId: string, kind: string, dueDate: string): string {
  return `${userId}|${kind}:${dueDate}`;
}

/** Snoozes in the company that still hold back or are due today, keyed by person and deadline. */
export async function loadReminderSnoozes(companyId: string, today: string) {
  const rows = await getDb()
    .select({
      userId: deadlineReminderSnoozes.userId,
      kind: deadlineReminderSnoozes.kind,
      dueDate: deadlineReminderSnoozes.dueDate,
      remindOn: deadlineReminderSnoozes.remindOn,
    })
    .from(deadlineReminderSnoozes)
    .where(and(eq(deadlineReminderSnoozes.companyId, companyId), gte(deadlineReminderSnoozes.remindOn, today)));
  const byKey = new Map(rows.map((r) => [snoozeKey(r.userId, r.kind, r.dueDate), r.remindOn]));
  return (userId: string, kind: string, dueDate: string) => byKey.get(snoozeKey(userId, kind, dueDate)) ?? null;
}

/** When this person will next be reminded of a deadline they snoozed, if it's still to come. */
export async function reminderSnoozedUntil(
  companyId: string,
  userId: string,
  kind: string,
  dueDate: string,
  today: string,
): Promise<string | null> {
  const [row] = await getDb()
    .select({ remindOn: deadlineReminderSnoozes.remindOn })
    .from(deadlineReminderSnoozes)
    .where(
      and(
        eq(deadlineReminderSnoozes.companyId, companyId),
        eq(deadlineReminderSnoozes.userId, userId),
        eq(deadlineReminderSnoozes.kind, kind),
        eq(deadlineReminderSnoozes.dueDate, dueDate),
        gte(deadlineReminderSnoozes.remindOn, today),
      ),
    )
    .limit(1);
  return row?.remindOn ?? null;
}

/** Hold this person's reminders for a deadline back until `remindOn`, then remind them that day. */
export async function snoozeReminder(params: {
  companyId: string;
  userId: string;
  kind: string;
  dueDate: string;
  remindOn: string;
}): Promise<void> {
  const { companyId, userId, kind, dueDate, remindOn } = params;
  await getDb()
    .insert(deadlineReminderSnoozes)
    .values({ companyId, userId, kind, dueDate, remindOn })
    .onConflictDoUpdate({
      target: [
        deadlineReminderSnoozes.companyId,
        deadlineReminderSnoozes.userId,
        deadlineReminderSnoozes.kind,
        deadlineReminderSnoozes.dueDate,
      ],
      set: { remindOn },
    });
}
