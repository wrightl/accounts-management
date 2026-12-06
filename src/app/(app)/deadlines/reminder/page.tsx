import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { todayIsoDate } from "@/lib/dates";
import { DEADLINE_HREF, reminderText, shortDay } from "@/lib/deadlines/effort";
import { getDeadlines } from "@/lib/deadlines/queries";
import { reminderSnoozedUntil } from "@/lib/deadlines/reminders";
import { ensureLocalUser } from "@/lib/users";
import { buttonClasses } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { ReminderSnooze } from "@/components/deadlines/reminder-snooze";

export const metadata: Metadata = { title: "Deadline reminder" };

/**
 * Where a deadline reminder opens: what's due, how long it takes and when to
 * start, with where to do it and Remind me tomorrow or next Monday.
 */
export default async function DeadlineReminderPage({
  searchParams,
}: {
  searchParams: Promise<{ d?: string | string[] }>;
}) {
  const session = await guardTenantPage("filing:read");
  const { d } = await searchParams;
  const ref = typeof d === "string" ? d : "";
  const today = todayIsoDate();
  const { deadlines } = await getDeadlines(session.companyId, today);
  const deadline = deadlines.find((x) => `${x.kind}:${x.dueDate}` === ref);

  if (!deadline || deadline.status === "done") {
    return (
      <div>
        <PageHeader title="Deadline reminder" />
        <p className="mt-6 text-sm">
          {deadline ? `${deadline.label} is done, so there's nothing more to do.` : "This deadline isn't on your list any more."}
        </p>
        <Link href="/deadlines" className={`${buttonClasses("secondary")} mt-4`}>
          See all deadlines
        </Link>
      </div>
    );
  }

  const userId = session.localUserId ?? (await ensureLocalUser(session));
  const snoozed = await reminderSnoozedUntil(session.companyId, userId, deadline.kind, deadline.dueDate, today);
  const { title, body } = reminderText(deadline, today);
  const href = DEADLINE_HREF[deadline.kind] ?? "/deadlines";

  return (
    <div className="max-w-2xl">
      <PageHeader title={title} />
      <p className="mt-4">{body}</p>
      <p className="mt-2 text-sm text-muted">{deadline.detail}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Link href={href} className={buttonClasses("primary")}>
          {href === "/deadlines" ? "Open deadlines" : "Start now"}
        </Link>
      </div>
      <ReminderSnooze
        kind={deadline.kind}
        dueDate={deadline.dueDate}
        dueToday={deadline.dueDate === today}
        snoozedUntil={snoozed ? shortDay(snoozed, today) : null}
      />
    </div>
  );
}
