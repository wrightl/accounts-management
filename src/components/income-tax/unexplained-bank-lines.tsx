"use client";

import Link from "next/link";
import { useState } from "react";
import { MoneyOutDialog } from "@/components/bank/money-out-dialog";
import { DisplayDate } from "@/components/date-format-provider";
import { Button, buttonClasses } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import type { UnexplainedBankLines as Lines, UnexplainedPayment } from "@/lib/bank/unexplained";
import { formatGBP } from "@/lib/money";

const TAX_PAYMENTS = "Tax payments";

/**
 * Bank lines in the period that nobody has matched or explained, so they are
 * missing from the update. A warning only: it doesn't stop anyone sending.
 */
export function UnexplainedBankLines({
  lines,
  range,
  returnTo,
  canWrite,
  className,
}: {
  lines: Lines;
  range: { from: string; to: string };
  /** This page, to come back to after recording an expense. */
  returnTo: string;
  canWrite: boolean;
  className?: string;
}) {
  const [notExpense, setNotExpense] = useState<UnexplainedPayment | null>(null);
  if (lines.out.count === 0 && lines.in.count === 0) return null;
  const listHref = (type: "incoming" | "outgoing") =>
    `/transactions?${new URLSearchParams({ reconciliation: "unreconciled", type, ...range })}`;
  const hidden = lines.out.count - lines.payments.length;

  return (
    <Callout tone="warning" className={className}>
      <p>You can still send this update, but some bank transactions have no explanation, so they aren&apos;t in it.</p>
      {lines.in.count > 0 ? (
        <p className="mt-2">
          <strong>Money in:</strong> {lines.in.count} {lines.in.count === 1 ? "payment" : "payments"} (
          {formatGBP(lines.in.pence)}) could be missing income.{" "}
          <Link href={listHref("incoming")} className="underline">
            See money in
          </Link>
        </p>
      ) : null}
      {lines.out.count > 0 ? (
        <>
          <p className="mt-2">
            <strong>Money out:</strong> {lines.out.count} {lines.out.count === 1 ? "payment" : "payments"} (
            {formatGBP(lines.out.pence)}) could be missing costs. If you&apos;ve already recorded the expense, link it
            on Transactions instead, so it isn&apos;t counted twice.{" "}
            <Link href={listHref("outgoing")} className="underline">
              See money out
            </Link>
          </p>
          <ul className="mt-3 space-y-2">
            {lines.payments.map((p) => (
              <li
                key={p.bankTransactionId}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-3 text-sm"
              >
                <span>
                  <DisplayDate value={p.bookedAt} /> · {p.payee ?? "Bank payment"} ·{" "}
                  <span className="tabular-nums">{formatGBP(p.amountPence)}</span>
                  {p.spendingCategory ? (
                    <span className="block text-xs text-muted">{p.spendingCategory}</span>
                  ) : null}
                </span>
                {p.locked ? (
                  <span className="text-xs text-muted">In a locked period, so it can&apos;t be changed.</span>
                ) : !canWrite ? null : p.hasSuggestion ? (
                  <Link
                    href={`/transactions?${new URLSearchParams({ reconciliation: "unreconciled", type: "outgoing", from: p.bookedAt, to: p.bookedAt })}`}
                    className={buttonClasses("secondary")}
                  >
                    Check suggested match
                  </Link>
                ) : (
                  <span className="flex flex-wrap gap-2">
                    <Link
                      href={`/expenses/new?${new URLSearchParams({ bankTransactionId: p.bankTransactionId, returnTo })}`}
                      className={buttonClasses("secondary")}
                    >
                      Record as expense
                    </Link>
                    <Button type="button" variant="ghost" onClick={() => setNotExpense(p)}>
                      Not an expense
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {hidden > 0 ? (
            <p className="mt-2">
              <Link href={listHref("outgoing")} className="underline">
                See {hidden} more on Transactions
              </Link>
            </p>
          ) : null}
        </>
      ) : null}
      {notExpense ? (
        <MoneyOutDialog
          transactionIds={[notExpense.bankTransactionId]}
          defaultType={notExpense.spendingCategory === TAX_PAYMENTS ? "tax_or_loan" : "transfer"}
          allowDrawings
          onClose={() => setNotExpense(null)}
        />
      ) : null}
    </Callout>
  );
}
