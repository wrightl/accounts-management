"use client";

import { useState, useTransition } from "react";
import { snoozeTodayItemAction } from "@/actions/today";
import { buttonClasses } from "@/components/ui/button";

/** Hides one Today item until tomorrow. The next most important takes its place. */
export function NotNowButton({ itemKey, title }: { itemKey: string; title: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className={buttonClasses("ghost", "border-transparent px-3")}
        aria-label={`Not now: ${title}`}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await snoozeTodayItemAction(itemKey);
            setError(result.ok ? null : result.error);
          })
        }
      >
        {pending ? "Hiding…" : "Not now"}
      </button>
      {error ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
