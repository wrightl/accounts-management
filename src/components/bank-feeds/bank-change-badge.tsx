"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { keepAlfaVersionAction, takeBankVersionAction } from "@/actions/bank-feeds";
import type { ActionResult } from "@/actions/result";
import type { BankChange } from "@/lib/bank/queries";

/**
 * Marks a feed row the bank changed after it was reconciled or locked, or
 * withdrew. Alfa kept the row as it was; someone checks and either takes the
 * bank's version (once the row is unmatched and the period open) or keeps
 * Alfa's.
 */
export function BankChangeBadge({ rowId, change, canWrite }: { rowId: string; change: BankChange; canWrite: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (action: (id: string) => Promise<ActionResult>) => {
    setError(null);
    startTransition(async () => {
      const result = await action(rowId);
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  };

  return (
    <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <span
        className="inline-flex items-center rounded-full bg-warning-wash px-2.5 py-0.5 font-medium text-warning"
        title={
          change.withdrawn
            ? "The bank no longer lists this transaction, often because it was reversed or corrected. Alfa kept it until you decide."
            : "The bank changed this transaction after it was reconciled or the period was locked, so Alfa kept its own figures."
        }
      >
        {change.label}
      </span>
      {canWrite ? (
        <>
          <button
            type="button"
            className="text-muted underline underline-offset-2 hover:no-underline disabled:opacity-50"
            disabled={pending}
            onClick={() => run(takeBankVersionAction)}
          >
            {change.withdrawn ? "Remove it" : "Use the bank\u2019s version"}
          </button>
          <button
            type="button"
            className="text-muted underline underline-offset-2 hover:no-underline disabled:opacity-50"
            disabled={pending}
            onClick={() => run(keepAlfaVersionAction)}
          >
            Keep as it is
          </button>
        </>
      ) : null}
      {error ? <span className="text-destructive">{error}</span> : null}
    </span>
  );
}
