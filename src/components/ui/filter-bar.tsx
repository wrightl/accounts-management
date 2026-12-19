"use client";

import Form from "next/form";
import type { ReactNode } from "react";
import { filterBarClasses } from "@/components/ui/list-layout";

/**
 * A list's filter bar for pages whose filters are plain URL params. It is a
 * GET form: a dropdown, date or checkbox applies as soon as it changes, and a
 * search box applies on Enter or the Search button, so no filter is left set
 * but unapplied. Every field starts from the URL, and `resetKey` (the applied
 * filters) remounts them so Clear and back/forward reset what they show.
 */
export function FilterBar({
  action,
  resetKey,
  keep = [],
  className,
  children,
}: {
  action: string;
  /** Changes whenever the applied filters do, such as JSON of them. */
  resetKey: string;
  /** Params the bar doesn't show but must keep, such as the sort. */
  keep?: [string, string][];
  className?: string;
  children: ReactNode;
}) {
  return (
    <Form
      action={action}
      scroll={false}
      role="search"
      className={filterBarClasses(className)}
      onChange={(e) => {
        const target = e.target;
        if (target instanceof HTMLInputElement) {
          // Typing in a search box waits for Enter, not each change.
          if (["search", "text"].includes(target.type)) return;
          // Typing a year digit by digit passes through 0002, 0020 and 0202 first.
          if (target.type === "date" && target.value && Number(target.value.slice(0, 4)) < 1900) {
            return;
          }
        }
        e.currentTarget.requestSubmit();
      }}
    >
      {keep.map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div key={resetKey} className="contents">
        {children}
      </div>
    </Form>
  );
}
