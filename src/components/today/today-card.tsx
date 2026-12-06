import Link from "next/link";
import { DisplayDate } from "@/components/date-format-provider";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import type { TodayList } from "@/lib/today/queries";
import { NotNowButton } from "@/components/today/not-now-button";
import { QuickActionButton } from "@/components/today/quick-action-button";
import { NextStep } from "@/components/today/next-step";

/**
 * At most three things to do now, the most important first. Each has a
 * button that goes straight to where it's done, one that finishes it here
 * when Alfa can, and "Not now" to hide it until tomorrow.
 */
export function TodayCard({ list, className }: { list: TodayList; className?: string }) {
  return (
    <Card className={className}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <CardTitle>Today</CardTitle>
        {list.items.length > 0 ? <NextStep list={list} /> : null}
      </div>
      {list.items.length === 0 ? (
        <p className="mt-2 text-sm">
          You&apos;re up to date.
          {list.nextDeadline ? (
            <>
              {" "}
              Next: {list.nextDeadline.label} on <DisplayDate value={list.nextDeadline.dueDate} />.
            </>
          ) : null}
        </p>
      ) : (
        <ol className="mt-3 divide-y divide-border" aria-label="Things to do today">
          {list.items.map((item, i) => (
            <li
              key={item.key}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="font-medium">{item.title}</p>
                {item.detail ? <p className="text-sm text-muted">{item.detail}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {item.quick ? (
                  <QuickActionButton action={item.quick} title={item.title} strong={i === 0} />
                ) : null}
                <Link
                  href={item.href}
                  // Only the most important gets the strong button, so the three don't compete.
                  className={buttonClasses(i === 0 && !item.quick ? "secondary" : "ghost", "px-4")}
                >
                  {item.actionLabel}
                </Link>
                <NotNowButton itemKey={item.key} title={item.title} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
