"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { notADuplicateAction } from "@/actions/bank-feeds";

/**
 * Marks a bank feed row that looks like a CSV row already imported. Someone
 * can confirm it's a real, separate transaction, which clears the flag.
 */
export function PossibleDuplicateBadge({ rowId, canWrite }: { rowId: string; canWrite: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <span
        className="inline-flex items-center rounded-full bg-warning-wash px-2.5 py-0.5 font-medium text-warning"
        title="Same date, amount and payee as a transaction imported from a CSV statement. Check it isn't counted twice."
      >
        Possible duplicate
      </span>
      {canWrite ? (
        <button
          type="button"
          className="text-muted underline underline-offset-2 hover:no-underline disabled:opacity-50"
          disabled={pending}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await notADuplicateAction(rowId);
              if (!result.ok) setError(result.error);
              else router.refresh();
            });
          }}
        >
          Not a duplicate
        </button>
      ) : null}
      {error ? <span className="text-destructive">{error}</span> : null}
    </span>
  );
}
