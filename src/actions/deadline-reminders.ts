"use server";

import { revalidatePath } from "next/cache";
import { requireActionPermission } from "@/lib/auth";
import { todayIsoDate } from "@/lib/dates";
import { nextMonday } from "@/lib/deadlines/effort";
import { deadlineRefError } from "@/lib/deadlines/filings";
import { REMINDER_DAY_CHOICES } from "@/lib/deadlines/reminder-steps";
import { saveReminderSteps, snoozeReminder } from "@/lib/deadlines/reminders";
import { addDays } from "@/lib/ledger/corporation-tax";
import { ensureLocalUser } from "@/lib/users";
import type { ActionResult } from "@/actions/result";

/**
 * "Remind me tomorrow" or "next Monday" on a deadline reminder. It's a
 * personal choice, so anyone who can see the deadlines can make it. Never
 * later than the due date.
 */
export async function snoozeDeadlineReminder(
  kind: string,
  dueDate: string,
  when: string,
): Promise<ActionResult & { remindOn?: string }> {
  const authz = await requireActionPermission("filing:read");
  if (!authz.ok) return authz;
  const invalid = deadlineRefError(kind, dueDate);
  if (invalid) return { ok: false, error: invalid };
  if (when !== "tomorrow" && when !== "monday") return { ok: false, error: "Choose tomorrow or next Monday." };
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };

  const today = todayIsoDate();
  const chosen = when === "tomorrow" ? addDays(today, 1) : nextMonday(today);
  const remindOn = chosen > dueDate ? dueDate : chosen;
  if (remindOn <= today) return { ok: false, error: "It's due today, so there's no later reminder." };

  const userId = user.localUserId ?? (await ensureLocalUser(user));
  await snoozeReminder({ companyId: user.companyId, userId, kind, dueDate, remindOn });
  revalidatePath("/deadlines/reminder");
  return { ok: true, id: `${kind}:${dueDate}`, remindOn };
}

/** Which days before a deadline this person is reminded, and whether on the start-by day. */
export async function saveDeadlineReminderSteps(input: { days: unknown; startBy: unknown }): Promise<ActionResult> {
  const authz = await requireActionPermission("filing:read");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };
  const days = Array.isArray(input?.days) ? input.days : null;
  if (!days || typeof input.startBy !== "boolean") return { ok: false, error: "Choose when to be reminded." };
  if (days.some((d) => !(REMINDER_DAY_CHOICES as readonly unknown[]).includes(d))) {
    return { ok: false, error: "Choose from the days shown." };
  }
  const userId = user.localUserId ?? (await ensureLocalUser(user));
  await saveReminderSteps(userId, user.companyId, {
    days: (REMINDER_DAY_CHOICES as readonly number[]).filter((d) => days.includes(d)),
    startBy: input.startBy,
  });
  revalidatePath("/settings/notifications");
  return { ok: true, id: userId };
}
