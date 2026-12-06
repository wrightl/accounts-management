"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { snoozeDeadlineReminder } from "@/actions/deadline-reminders";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-store";

/** Not now: remind me tomorrow or next Monday instead of on the usual days. */
export function ReminderSnooze({
  kind,
  dueDate,
  dueToday,
  snoozedUntil,
}: {
  kind: string;
  dueDate: string;
  dueToday: boolean;
  /** When this person will next be reminded, if they snoozed it. */
  snoozedUntil: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (dueToday) return null;

  const snooze = (when: "tomorrow" | "monday") =>
    startTransition(async () => {
      const result = await snoozeDeadlineReminder(kind, dueDate, when);
      if (!result.ok) {
        toast(result.error);
        return;
      }
      router.refresh();
    });

  return (
    <section className="mt-8 rounded-xl border border-border p-4" aria-labelledby="reminder-snooze">
      <h2 id="reminder-snooze" className="font-medium">
        Not now?
      </h2>
      {snoozedUntil ? (
        <p role="status" className="mt-1 text-sm text-muted">
          We&apos;ll remind you again on {snoozedUntil}.
        </p>
      ) : (
        <p className="mt-1 text-sm text-muted">Choose when to be reminded again.</p>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        <Button type="button" variant="secondary" disabled={pending} onClick={() => snooze("tomorrow")}>
          Remind me tomorrow
        </Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => snooze("monday")}>
          Remind me next Monday
        </Button>
      </div>
    </section>
  );
}
