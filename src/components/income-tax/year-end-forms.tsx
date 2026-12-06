"use client";

import { Calculator, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  addBroughtForwardLossAction,
  makeFinalDeclarationAction,
  refreshItsaCalculationAction,
  saveAnnualFiguresAction,
  sendAnnualSummaryAction,
  triggerFinalCalculationAction,
} from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { FieldError, Input, Label } from "@/components/ui/form";
import { Term } from "@/components/ui/term";

type Result = { ok: boolean; error?: string };

/** Run an action, show its error, and refresh the page when it worked. */
function useAction() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(fn: () => Promise<Result>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.ok) setError(result.error ?? "That didn't work.");
      else after?.();
      router.refresh();
    });
  }
  return { pending, error, run };
}

/** The year-end adjustments and capital allowances (roadmap item 19, PR 5). */
export function AnnualFiguresForm({
  taxYear,
  fields,
  values,
  nothingToAdd,
  canEdit,
  canSend,
  needsSending,
}: {
  taxYear: string;
  fields: Array<{ key: string; section: string; label: string; hint: string }>;
  values: Record<string, string>;
  nothingToAdd: boolean;
  canEdit: boolean;
  canSend: boolean;
  needsSending: boolean;
}) {
  const { pending, error, run } = useAction();
  const [none, setNone] = useState(nothingToAdd);

  function save(form: FormData) {
    const input: Record<string, string> = {};
    for (const f of fields) input[f.key] = String(form.get(f.key) ?? "");
    run(() => saveAnnualFiguresAction(taxYear, input, none));
  }

  return (
    <div className="space-y-4">
      <form action={save} className="space-y-4">
        {(["allowances", "adjustments"] as const).map((section) => (
          <fieldset key={section} className="space-y-3" disabled={!canEdit || pending || none}>
            <legend className="text-sm font-semibold">
              {section === "allowances" ? <Term id="capitalAllowances" /> : "Adjustments to profit"}
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              {fields
                .filter((f) => f.section === section)
                .map((f) => (
                  <div key={f.key}>
                    <Label htmlFor={`annual-${f.key}`}>{f.label}</Label>
                    <Input id={`annual-${f.key}`} name={f.key} inputMode="decimal" placeholder="£" defaultValue={values[f.key] ?? ""} />
                    <p className="mt-1 text-xs text-muted">{f.hint}</p>
                  </div>
                ))}
            </div>
          </fieldset>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={none} disabled={!canEdit || pending} onChange={(e) => setNone(e.target.checked)} />
          There are no year-end adjustments or allowances for this year
        </label>
        {canEdit ? (
          <Button type="submit" variant="ghost" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        ) : null}
      </form>
      {canSend && needsSending ? (
        <Button type="button" disabled={pending} onClick={() => run(() => sendAnnualSummaryAction(taxYear))}>
          <Send className="h-4 w-4" />
          {pending ? "Sending…" : "Send to HMRC"}
        </Button>
      ) : null}
      <FieldError>{error}</FieldError>
    </div>
  );
}

/** Record a loss from an earlier year with HMRC, to carry forward. */
export function LossForm({ taxYear, years }: { taxYear: string; years: Array<{ value: string; label: string }> }) {
  const { pending, error, run } = useAction();
  return (
    <form
      action={(form) =>
        run(() => addBroughtForwardLossAction(String(form.get("lossYear") ?? ""), String(form.get("lossAmount") ?? ""), taxYear))
      }
      className="flex flex-wrap items-end gap-3"
    >
      <div>
        <Label htmlFor="lossYear">Tax year the loss comes from</Label>
        <select id="lossYear" name="lossYear" className="block rounded border border-border bg-surface px-2 py-2 text-sm" disabled={pending}>
          {years.map((y) => (
            <option key={y.value} value={y.value}>
              {y.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="lossAmount">Loss</Label>
        <Input id="lossAmount" name="lossAmount" inputMode="decimal" placeholder="£" disabled={pending} />
      </div>
      <Button type="submit" variant="ghost" disabled={pending}>
        {pending ? "Sending…" : "Tell HMRC"}
      </Button>
      <FieldError>{error}</FieldError>
    </form>
  );
}

/** Ask HMRC for the final calculation, and fetch it once HMRC has worked it out. */
export function FinalCalculationButton({ taxYear, pendingCalculationId }: { taxYear: string; pendingCalculationId: string | null }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [waitError, setWaitError] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingCalculationId) return;
    // HMRC takes a few seconds: try every six, up to five times, then leave it for the next visit.
    let tries = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      timer = setTimeout(async () => {
        tries++;
        const result = await refreshItsaCalculationAction(pendingCalculationId);
        if (stopped) return;
        if (!result.ok) setWaitError(result.error);
        else if (result.status === "ready") router.refresh();
        else if (tries < 5) attempt();
        else setWaitError("HMRC is taking a while. Reload the page in a minute to see the calculation.");
      }, 6_000);
    };
    attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pendingCalculationId, router]);
  return (
    <div className="space-y-2">
      <Button type="button" variant="ghost" disabled={pending} onClick={() => run(() => triggerFinalCalculationAction(taxYear))}>
        <Calculator className="h-4 w-4" />
        {pending ? "Asking HMRC…" : "Ask HMRC for the final calculation"}
      </Button>
      <FieldError>{error ?? waitError}</FieldError>
    </div>
  );
}

/** The declaration and the button that makes it. */
export function FinalDeclarationForm({
  taxYear,
  calculationId,
  declaration,
}: {
  taxYear: string;
  calculationId: string;
  declaration: string;
}) {
  const { pending, error, run } = useAction();
  const [otherIncome, setOtherIncome] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [done, setDone] = useState(false);
  if (done) return <Callout tone="success">HMRC has your final declaration. A receipt is on its way by email.</Callout>;
  return (
    <div className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={otherIncome} disabled={pending} onChange={(e) => setOtherIncome(e.target.checked)} />
        HMRC has all my other income for the year, such as employment, property, savings, dividends and pensions,
        through other software or HMRC&apos;s own service. Alfa only sends this business.
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={declared} disabled={pending} onChange={(e) => setDeclared(e.target.checked)} />
        {declaration}
      </label>
      <Button
        type="button"
        disabled={pending || !otherIncome || !declared}
        onClick={() => run(() => makeFinalDeclarationAction(taxYear, calculationId, declared, otherIncome), () => setDone(true))}
      >
        <Send className="h-4 w-4" />
        {pending ? "Sending…" : "Make the final declaration"}
      </Button>
      <FieldError>{error}</FieldError>
    </div>
  );
}
