"use client";

import { useState, useTransition } from "react";
import { saveDeadlineReminderSteps } from "@/actions/deadline-reminders";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import {
  REMINDER_DAY_CHOICES,
  reminderDayLabel,
  type DeadlineReminderSteps as Steps,
} from "@/lib/deadlines/reminder-steps";

/** When to be reminded of tax and filing deadlines. */
export function DeadlineReminderSteps({ initial }: { initial: Steps }) {
  const [days, setDays] = useState<number[]>(initial.days);
  const [startBy, setStartBy] = useState(initial.startBy);
  const [pending, startTransition] = useTransition();

  function toggle(day: number, on: boolean) {
    setDays((current) => (on ? [...current, day] : current.filter((d) => d !== day)));
  }

  function save() {
    startTransition(async () => {
      const result = await saveDeadlineReminderSteps({ days, startBy });
      toast(result.ok ? "Reminder days saved" : result.error);
    });
  }

  return (
    <Card>
      <fieldset>
        <legend className="text-sm font-medium">Deadline reminders</legend>
        <p className="mt-1 text-xs text-muted">
          Each reminder says how long the job takes and when to start. Choose when they come. Turn
          them off altogether in the list above.
        </p>
        <div className="mt-3 space-y-2 text-sm">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={startBy}
              disabled={pending}
              onChange={(e) => setStartBy(e.target.checked)}
              className="h-4 w-4 accent-navy"
            />
            On the day to start
          </label>
          {REMINDER_DAY_CHOICES.map((day) => (
            <label key={day} className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={days.includes(day)}
                disabled={pending}
                onChange={(e) => toggle(day, e.target.checked)}
                className="h-4 w-4 accent-navy"
              />
              {reminderDayLabel(day)}
            </label>
          ))}
        </div>
        <Button type="button" variant="secondary" className="mt-4" disabled={pending} onClick={save}>
          Save reminder days
        </Button>
      </fieldset>
    </Card>
  );
}
