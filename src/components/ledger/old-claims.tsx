"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { settleOldClaims, unsettleOldClaim } from "@/actions/ledger";
import { DisplayDate } from "@/components/date-format-provider";
import { useAlert } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";
import type { OldClaim } from "@/lib/expenses/settle";
import { formatGBP } from "@/lib/money";

/**
 * Unpaid claims from on or before the opening balances, to say which of them
 * the opening loan balances already include. Ticked to start with for anyone
 * whose opening balance was entered. Key it on the claims and their owners'
 * balances, so a change to either starts from fresh ticks.
 */
export function OldClaims({
  claims,
  asAt,
  canOpenReimbursements,
}: {
  claims: readonly OldClaim[];
  asAt: string;
  /** Accountants can't open a reimbursement until it is paid. */
  canOpenReimbursements: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(claims.filter((c) => c.hasOpeningBalance && !c.reimbursementId).map((c) => c.id)),
  );
  const people = [...Map.groupBy(claims, (c) => c.personId).values()];
  const chosen = claims.filter((c) => ticked.has(c.id));
  const chosenPence = chosen.reduce((total, c) => total + c.amountPence, 0);

  const set = (ids: readonly string[], on: boolean) => {
    setError(null);
    setTicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  return (
    <div>
      <h3 className="font-display font-semibold">Are these claims already in your opening balances?</h3>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        They&apos;re dated on or before <DisplayDate value={asAt} /> and still show as owed. If the
        director&apos;s loan balances you entered already include them, mark them as included so
        they aren&apos;t paid twice. They stay as costs in their own year, and what each person is
        owed is then in their director&apos;s loan.
      </p>
      <div className="mt-4 space-y-5">
        {people.map((theirs) => {
          const { personId, personName, hasOpeningBalance } = theirs[0]!;
          const free = theirs.filter((c) => !c.reimbursementId).map((c) => c.id);
          const on = free.filter((id) => ticked.has(id)).length;
          return (
            <fieldset key={personId} disabled={pending}>
              <legend className="sr-only">Claims by {personName}</legend>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <label className="flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    aria-label={`Select all claims by ${personName}`}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < free.length;
                    }}
                    disabled={free.length === 0}
                    checked={free.length > 0 && on === free.length}
                    onChange={(e) => set(free, e.target.checked)}
                  />
                  {personName}
                </label>
                <span className="tabular-nums text-muted">
                  {formatGBP(theirs.reduce((total, c) => total + c.amountPence, 0))} in{" "}
                  {theirs.length === 1 ? "1 claim" : `${theirs.length} claims`}
                </span>
              </div>
              {hasOpeningBalance ? null : (
                <p className="mt-1 pl-6 text-xs text-warning">
                  No opening balance was entered for {personName}. Only tick these if it was nil
                  because they were already counted.
                </p>
              )}
              <ul className="mt-2 divide-y divide-border border-y border-border text-sm">
                {theirs.map((c) => (
                  <li key={c.id} className="flex items-start gap-2 py-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      aria-label={`${c.reference} ${c.description}`}
                      disabled={Boolean(c.reimbursementId)}
                      checked={ticked.has(c.id)}
                      onChange={(e) => set([c.id], e.target.checked)}
                    />
                    <div className="min-w-0 flex-1">
                      <Link href={`/expenses/${c.id}`} className="font-medium hover:underline">
                        {c.description}
                      </Link>
                      <p className="text-xs text-muted">
                        {c.reference} · <DisplayDate value={c.spentAt} />
                      </p>
                      {c.reimbursementId ? (
                        <p className="text-xs text-warning">
                          On a reimbursement that hasn&apos;t been paid.{" "}
                          {canOpenReimbursements ? (
                            <Link href={`/reimbursements/${c.reimbursementId}`} className="underline">
                              Take it off first
                            </Link>
                          ) : (
                            "The company needs to take it off first."
                          )}
                        </p>
                      ) : null}
                    </div>
                    <span className="tabular-nums">{formatGBP(c.amountPence)}</span>
                  </li>
                ))}
              </ul>
            </fieldset>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          disabled={pending || chosen.length === 0}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await settleOldClaims(chosen.map((c) => c.id));
              if (result.ok) router.refresh();
              else setError(result.error);
            });
          }}
        >
          {pending ? "Saving…" : "Mark as included"}
        </Button>
        <span className="text-sm text-muted">
          {chosen.length} selected, {formatGBP(chosenPence)}
        </span>
      </div>
      <FieldError>{error}</FieldError>
    </div>
  );
}

/** On a settled claim's own page, for when it wasn't in the opening balances after all. */
export function UnsettleClaimButton({ expenseId }: { expenseId: string }) {
  const router = useRouter();
  const { confirm } = useAlert();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        disabled={pending}
        onClick={async () => {
          const ok = await confirm({
            title: "Put back to reimbursable",
            message:
              "Use this if the claim wasn't in your opening balances. It will show as owed again, and can be reimbursed.",
            confirmLabel: "Put back",
          });
          if (!ok) return;
          setError(null);
          startTransition(async () => {
            const result = await unsettleOldClaim(expenseId);
            if (result.ok) router.refresh();
            else setError(result.error);
          });
        }}
      >
        {pending ? "Saving…" : "Put back to reimbursable"}
      </Button>
      <FieldError>{error}</FieldError>
    </div>
  );
}
