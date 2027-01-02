"use client";

import { Ban, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { disallowExpenses, restoreExpense } from "@/actions/expenses";
import { useAlert } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { FieldError, Label, Textarea } from "@/components/ui/form";
import {
  DISALLOW_REASON_MAX,
  disallowEffects,
  type ClaimToDisallow,
} from "@/lib/expenses/disallow-rules";

type Claim = ClaimToDisallow & { id: string };

/** Asks why, and says what will change, before marking claims as not allowed. */
function DisallowDialog({
  claims,
  openingBalancesAsAt,
  onClose,
  onSaved,
}: {
  claims: readonly Claim[];
  openingBalancesAsAt: string | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const one = claims.length === 1;
  const effects = disallowEffects(claims, openingBalancesAsAt);
  const close = () => {
    if (!pending) onClose();
  };

  return (
    <Dialog
      open
      onClose={close}
      title={one ? "Not an allowable claim" : `${claims.length} claims that aren't allowed`}
    >
      <p className="text-sm text-muted">
        Use this for something that should never have been claimed from the company, such as a cost
        from before it was incorporated.
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
        <li>
          {one ? "It" : "They"} will be left out of your costs, tax and reports, but kept here with{" "}
          {one ? "its" : "their"} receipts.
        </li>
        {effects.map((effect) => (
          <li key={effect}>{effect}</li>
        ))}
        {claims.some((c) => c.status === "reimbursed") ? (
          <li>Reimbursements already paid, and their bank payments, stay as they are.</li>
        ) : null}
        {claims.some((c) => c.status === "reimbursable") ? (
          <li>
            {one
              ? "If it's on a reimbursement that hasn't been paid, it will be taken off it."
              : "Any on a reimbursement that hasn't been paid will be taken off it."}
          </li>
        ) : null}
      </ul>
      <div className="mt-4">
        <Label htmlFor="disallow-reason">Why {one ? "isn't it" : "aren't they"} allowed?</Label>
        <Textarea
          id="disallow-reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setReasonError(null);
          }}
          disabled={pending}
          rows={3}
          maxLength={DISALLOW_REASON_MAX}
          aria-invalid={Boolean(reasonError)}
          aria-describedby={reasonError ? "disallow-reason-error" : undefined}
        />
        <FieldError id="disallow-reason-error">{reasonError}</FieldError>
      </div>
      <FieldError>{error}</FieldError>
      <DialogActions>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() => {
            setError(null);
            if (!reason.trim()) {
              setReasonError("Say why, so you and your accountant can see it later");
              return;
            }
            startTransition(async () => {
              const result = await disallowExpenses({
                expenseIds: claims.map((c) => c.id),
                reason: reason.trim(),
              });
              if (!result.ok) {
                setReasonError(result.fieldErrors?.reason ?? null);
                setError(result.fieldErrors?.reason ? null : result.error);
                return;
              }
              onSaved?.();
              router.refresh();
              onClose();
            });
          }}
        >
          {pending ? "Saving…" : "Mark as not allowed"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** For one expense, on its own page. */
export function DisallowClaimButton({
  claim,
  openingBalancesAsAt,
}: {
  claim: Claim;
  openingBalancesAsAt: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
        <Ban className="h-4 w-4" />
        Not an allowable claim
      </Button>
      {open ? (
        <DisallowDialog
          claims={[claim]}
          openingBalancesAsAt={openingBalancesAsAt}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function RestoreClaimButton({ expenseId }: { expenseId: string }) {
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
            title: "Restore claim",
            message:
              "Put this claim back as it was? It will count in your costs, tax and the director's loan again.",
            confirmLabel: "Restore claim",
          });
          if (!ok) return;
          setError(null);
          startTransition(async () => {
            const result = await restoreExpense(expenseId);
            if (result.ok) router.refresh();
            else setError(result.error);
          });
        }}
      >
        <Undo2 className="h-4 w-4" />
        {pending ? "Restoring…" : "Restore claim"}
      </Button>
      <FieldError>{error}</FieldError>
    </div>
  );
}

type Selection = {
  claims: readonly Claim[];
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  setAll: (on: boolean) => void;
};

const SelectionContext = createContext<Selection | null>(null);

/**
 * Holds which claims on this page of the expenses list are ticked. `claims` are
 * the ones that can be marked. Key it on the list's params so a new page,
 * filter or sort starts with nothing ticked.
 */
export function ClaimSelectionProvider({
  claims,
  children,
}: {
  claims: readonly Claim[];
  children: ReactNode;
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  // A claim can stop being one that can be marked after a refresh; forget it.
  const selected = new Set(claims.filter((c) => ticked.has(c.id)).map((c) => c.id));
  return (
    <SelectionContext.Provider
      value={{
        claims,
        selected,
        toggle: (id) =>
          setTicked((prev) => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
          }),
        setAll: (on) => setTicked(on ? new Set(claims.map((c) => c.id)) : new Set()),
      }}
    >
      {children}
    </SelectionContext.Provider>
  );
}

export function SelectAllClaims() {
  const selection = useContext(SelectionContext);
  const ref = useRef<HTMLInputElement>(null);
  const count = selection?.selected.size ?? 0;
  const total = selection?.claims.length ?? 0;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = count > 0 && count < total;
  }, [count, total]);
  if (!selection) return null;
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Select all personally paid expenses on this page"
      disabled={total === 0}
      checked={total > 0 && count === total}
      onChange={(e) => selection.setAll(e.target.checked)}
    />
  );
}

/** Nothing for an expense that can't be marked, such as one the company paid. */
export function SelectClaim({ id, label }: { id: string; label: string }) {
  const selection = useContext(SelectionContext);
  if (!selection?.claims.some((c) => c.id === id)) return null;
  return (
    <input
      type="checkbox"
      aria-label={`Select ${label}`}
      checked={selection.selected.has(id)}
      onChange={() => selection.toggle(id)}
    />
  );
}

/** Shown above the table while anything is ticked. */
export function ClaimBulkActions({ openingBalancesAsAt }: { openingBalancesAsAt: string | null }) {
  const selection = useContext(SelectionContext);
  const [open, setOpen] = useState(false);
  if (!selection || selection.selected.size === 0) return null;
  const claims = selection.claims.filter((c) => selection.selected.has(c.id));
  return (
    <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
      <span className="text-sm text-muted">{claims.length} selected</span>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        <Ban className="h-4 w-4" />
        Not allowable
      </Button>
      <Button type="button" variant="ghost" onClick={() => selection.setAll(false)}>
        Clear
      </Button>
      {open ? (
        <DisallowDialog
          claims={claims}
          openingBalancesAsAt={openingBalancesAsAt}
          onClose={() => setOpen(false)}
          onSaved={() => selection.setAll(false)}
        />
      ) : null}
    </div>
  );
}
