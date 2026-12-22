"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sortRefundsAction } from "@/actions/bank";
import { DisplayDate } from "@/components/date-format-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { categoryOptions } from "@/components/ui/category-options";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { FieldError, Select } from "@/components/ui/form";
import { categoryOptionGroups } from "@/lib/categories/catalogue";
import { formatGBP } from "@/lib/money";

export type RefundToSortRow = {
  bankTransactionId: string;
  bookedAt: string;
  counterparty: string | null;
  description: string | null;
  amountPence: number;
  locked: boolean;
};

const REFUND_GROUPS = categoryOptionGroups("refund");

/**
 * The refunds still counting as income because nobody has said which cost
 * they refund, with a way to sort them. People who can't change the books see
 * the list without the pickers.
 */
export function RefundsToSort({
  rows,
  canWrite,
  intro,
  showAllHref,
  className,
}: {
  rows: readonly RefundToSortRow[];
  canWrite: boolean;
  /** What the refunds mean here, before the count. */
  intro?: string;
  /** Link to every refund still to sort, when this shows only some of them. */
  showAllHref?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  const total = rows.reduce((t, r) => t + r.amountPence, 0);
  const n = rows.length;
  const canSort = canWrite && rows.some((r) => !r.locked);

  return (
    <Callout tone="warning" className={className}>
      <p>
        {intro ? `${intro} ` : null}
        {n === 1 ? "One refund" : `${n} refunds`} ({formatGBP(total)}) {n === 1 ? "doesn't" : "don't"} say which
        cost {n === 1 ? "it refunds" : "they refund"}, so {n === 1 ? "it counts" : "they count"} as income. Naming the
        cost takes it off that expense instead.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => setOpen(true)}>
          {canSort ? "Sort refunds" : "See refunds"}
        </Button>
        {showAllHref ? (
          <Link href={showAllHref} className="text-sm underline">
            Show them on Transactions
          </Link>
        ) : null}
      </div>
      {open ? <SortRefundsDialog rows={rows} canWrite={canSort} onClose={() => setOpen(false)} /> : null}
    </Callout>
  );
}

function SortRefundsDialog({
  rows,
  canWrite,
  onClose,
}: {
  rows: readonly RefundToSortRow[];
  canWrite: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const items = Object.entries(chosen)
    .filter(([, category]) => category)
    .map(([bankTransactionId, refundCategory]) => ({ bankTransactionId, refundCategory }));

  const close = () => {
    if (!pending) onClose();
  };

  return (
    <Dialog open onClose={close} title="Refunds to sort">
      <p className="text-sm text-muted">
        Choose the cost each refund is for. It then reduces that cost in your profit and tax figures, instead of
        counting as income. You can save some now and leave the rest.
      </p>
      <ul className="mt-4 space-y-3">
        {rows.map((r) => (
          <li key={r.bankTransactionId} className="rounded border border-border p-3">
            <div className="flex flex-wrap justify-between gap-2 text-sm">
              <span>
                <DisplayDate value={r.bookedAt} /> · {r.counterparty ?? r.description ?? "Bank credit"}
              </span>
              <span className="tabular-nums">{formatGBP(r.amountPence)}</span>
            </div>
            {r.locked ? (
              <p className="mt-2 text-xs text-muted">In a locked period, so it can&apos;t be changed.</p>
            ) : canWrite ? (
              <Select
                aria-label={`Refund of, for ${r.counterparty ?? "this refund"}`}
                className="mt-2"
                value={chosen[r.bankTransactionId] ?? ""}
                onChange={(e) => setChosen((c) => ({ ...c, [r.bankTransactionId]: e.target.value }))}
                disabled={pending}
              >
                <option value="">Refund of…</option>
                {categoryOptions(REFUND_GROUPS)}
              </Select>
            ) : null}
          </li>
        ))}
      </ul>
      <FieldError>{error}</FieldError>
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      <DialogActions>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>
          {canWrite ? "Cancel" : "Close"}
        </Button>
        {canWrite ? (
          <Button
            type="button"
            disabled={pending || items.length === 0}
            onClick={() => {
              setError(null);
              setNote(null);
              startTransition(async () => {
                const result = await sortRefundsAction({ items });
                if (!result.ok) {
                  setError(result.error ?? "Could not save the refunds");
                  return;
                }
                router.refresh();
                if (result.skipped) {
                  setNote(
                    `${result.skipped === 1 ? "One refund was" : `${result.skipped} refunds were`} already sorted or locked, so ${result.skipped === 1 ? "it was" : "they were"} left as ${result.skipped === 1 ? "it was" : "they were"}.`,
                  );
                  return;
                }
                onClose();
              });
            }}
          >
            {pending ? "Saving…" : "Save"}
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
