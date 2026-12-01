"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { markExpensePaid } from "@/actions/expenses";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/form";
import { todayIsoDate } from "@/lib/dates";

/** Record that an unpaid bill was paid other than through a connected bank account. */
export function MarkPaidButton({ expenseId }: { expenseId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [paidOn, setPaidOn] = useState(() => todayIsoDate());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    if (pending) return;
    setOpen(false);
    setError(null);
  }

  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Mark as paid
      </Button>
      <Dialog open={open} onClose={close} title="Mark as paid">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            startTransition(async () => {
              const result = await markExpensePaid(expenseId, { paidOn });
              if (!result.ok) {
                setError(result.fieldErrors?.paidOn ?? result.error);
                return;
              }
              setOpen(false);
              router.refresh();
            });
          }}
        >
          <p className="text-sm text-muted">
            If the payment is in a connected bank account, link it instead so the date comes from
            the bank.
          </p>
          <div className="mt-4">
            <Label htmlFor="mark-paid-on" required>
              Date paid
            </Label>
            <Input
              id="mark-paid-on"
              type="date"
              value={paidOn}
              required
              onChange={(e) => setPaidOn(e.target.value)}
              disabled={pending}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "mark-paid-error" : undefined}
            />
            <FieldError id="mark-paid-error">{error}</FieldError>
          </div>
          <DialogActions>
            <Button type="button" variant="ghost" disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !paidOn}>
              {pending ? "Saving…" : "Mark as paid"}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}
