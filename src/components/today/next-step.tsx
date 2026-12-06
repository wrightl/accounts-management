"use client";

import Link from "next/link";
import { useState } from "react";
import { DisplayDate } from "@/components/date-format-provider";
import { Button, buttonClasses } from "@/components/ui/button";
import { NotNowButton } from "@/components/today/not-now-button";
import { QuickActionButton } from "@/components/today/quick-action-button";
import type { TodayList } from "@/lib/today/queries";

/**
 * "What should I do next?": the top of the Today list, one at a time, with
 * a sentence on why. Alfa's own ranking, not AI, so it's instant and free.
 * "Something else" steps through the rest of the list.
 */
export function NextStep({ list }: { list: TodayList }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const item = list.items.length > 0 ? list.items[index % list.items.length]! : null;

  if (!open) {
    return (
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
        What should I do next?
      </Button>
    );
  }

  return (
    <div
      role="region"
      aria-label="What to do next"
      aria-live="polite"
      className="w-full rounded-xl border border-border bg-surface p-4"
    >
      {!item ? (
        <p className="text-sm">
          You&apos;re up to date.
          {list.nextDeadline ? (
            <>
              {" "}
              Your next deadline is {list.nextDeadline.label} on{" "}
              <DisplayDate value={list.nextDeadline.dueDate} />.
            </>
          ) : null}
        </p>
      ) : (
        <>
          <p className="font-medium">{item.title}</p>
          <p className="mt-1 text-sm">{item.why}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1">
            {item.quick ? <QuickActionButton action={item.quick} title={item.title} strong /> : null}
            <Link
              href={item.href}
              className={buttonClasses(item.quick ? "ghost" : "secondary", "px-4")}
            >
              {item.actionLabel}
            </Link>
            {list.items.length > 1 ? (
              <button
                type="button"
                className={buttonClasses("ghost", "border-transparent px-3")}
                onClick={() => setIndex((i) => (i + 1) % list.items.length)}
              >
                Something else
              </button>
            ) : null}
            <NotNowButton itemKey={item.key} title={item.title} />
          </div>
        </>
      )}
    </div>
  );
}
