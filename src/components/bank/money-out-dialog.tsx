"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { explainBankCreditsAction, explainOwnerTransactionsAction } from "@/actions/bank";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { FieldError, Label, Select, Textarea } from "@/components/ui/form";

export type MoneyOutType = "transfer" | "tax_or_loan" | "drawings";

const HINT: Record<MoneyOutType, string> = {
  transfer: "Money moved between the business's own accounts.",
  tax_or_loan: "Tax paid to HMRC, or a loan being paid back. Record loan interest as an expense instead.",
  drawings: "Money you took out of the business for yourself.",
};

/** Say what money out was when it isn't a cost, for one payment or several. */
export function MoneyOutDialog({
  onClose,
  onSaved,
  transactionIds,
  defaultType = "transfer",
  allowDrawings = false,
}: {
  onClose: () => void;
  /** Called after a successful save, before the dialog closes. */
  onSaved?: () => void;
  transactionIds: readonly string[];
  defaultType?: MoneyOutType;
  /** Sole traders only. */
  allowDrawings?: boolean;
}) {
  const count = transactionIds.length;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [matchType, setMatchType] = useState<MoneyOutType>(defaultType);
  const [note, setNote] = useState("");

  const handleClose = () => {
    if (!pending) onClose();
  };

  return (
    <Dialog open onClose={handleClose} title={count === 1 ? "Not an expense" : `${count} payments that aren't expenses`}>
      <p className="text-sm text-muted">
        Say what {count === 1 ? "this payment was" : "these payments were"}, so {count === 1 ? "it leaves" : "they leave"}{" "}
        the unreconciled list. {count === 1 ? "It won't" : "They won't"} count as a cost.
      </p>
      <div className="mt-4 space-y-3">
        <div>
          <Label htmlFor="money-out-type">Type</Label>
          <Select
            id="money-out-type"
            value={matchType}
            onChange={(e) => setMatchType(e.target.value as MoneyOutType)}
            disabled={pending}
          >
            <option value="transfer">Transfer</option>
            <option value="tax_or_loan">Tax or loan</option>
            {allowDrawings ? <option value="drawings">Drawings</option> : null}
          </Select>
          <p className="mt-1 text-xs text-muted">{HINT[matchType]}</p>
        </div>
        <div>
          <Label htmlFor="money-out-note">Note (optional)</Label>
          <Textarea
            id="money-out-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={pending}
            rows={3}
          />
        </div>
      </div>
      <FieldError>{error}</FieldError>
      <DialogActions>
        <Button type="button" variant="ghost" disabled={pending} onClick={handleClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const input = { transactionIds: [...transactionIds], matchType, note: note.trim() || null };
              const result =
                matchType === "drawings"
                  ? await explainOwnerTransactionsAction(input)
                  : await explainBankCreditsAction(input);
              if (!result.ok) {
                setError(result.error ?? "Could not save");
                return;
              }
              onSaved?.();
              router.refresh();
              onClose();
            });
          }}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
