"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { keepAlfaVersionAction, takeBankVersionAction } from "@/actions/bank-feeds";
import type { ActionResult } from "@/actions/result";

/**
 * Marks a reconciled or locked feed row that the bank has since changed.
 * Alfa kept its own figures; someone checks the bank's version and either
 * takes it (once the row is unmatched and the period open) or keeps Alfa's.
 */
export function BankChangeBadge({ rowId, change, canWrite }: { rowId: string; change: string; canWrite: boolean }) {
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
        title="The bank changed this transaction after it was reconciled or the period was locked, so Alfa kept its own figures."
      >
        Bank changed this to {change}
      </span>
      {canWrite ? (
        <>
          <button
            type="button"
            className="text-muted underline underline-offset-2 hover:no-underline disabled:opacity-50"
            disabled={pending}
            onClick={() => run(takeBankVersionAction)}
          >
            Use the bank&apos;s version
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
