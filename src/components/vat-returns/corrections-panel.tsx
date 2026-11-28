"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { includeVatCorrections, removeVatCorrections } from "@/actions/vat-returns";
import { DisplayDate } from "@/components/date-format-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { FieldError } from "@/components/ui/form";
import { formatGBP } from "@/lib/money";

interface PeriodAmount {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  pence: number;
}

/** "£120.00 more to pay" or "£40.00 back". */
function signed(pence: number) {
  return pence < 0 ? `${formatGBP(-pence)} back` : `${formatGBP(pence)} more to pay`;
}

/**
 * Errors on earlier filed returns, and correcting them on this one (roadmap
 * item 18, PR 6): under HMRC's limit they go in Box 1 or Box 4; over it they
 * are reported on form VAT652.
 */
export function CorrectionsPanel({
  slug,
  canPrepare,
  canInclude,
  errors,
  included,
  thresholdPence,
  vat652Url,
}: {
  slug: string;
  canPrepare: boolean;
  /** False until the period has ended. */
  canInclude: boolean;
  /** Errors on filed returns not yet corrected anywhere. */
  errors: PeriodAmount[];
  /** Corrections this return already carries. */
  included: PeriodAmount[];
  thresholdPence: number;
  vat652Url: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const errorTotal = errors.reduce((t, e) => t + e.pence, 0);
  const includedTotal = included.reduce((t, e) => t + e.pence, 0);
  const overLimit = Math.abs(errorTotal + includedTotal) > thresholdPence;

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) setError(result.error ?? "Something went wrong.");
      else router.refresh();
    });
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-display text-lg font-semibold">Errors on earlier returns</h2>
      {included.length ? (
        <div className="space-y-2 text-sm">
          <p>
            This return corrects {included.length === 1 ? "an earlier return" : `${included.length} earlier returns`}:{" "}
            {signed(includedTotal)}, in Box {includedTotal < 0 ? 4 : 1}.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {included.map((c) => (
              <li key={c.periodKey}>
                <DisplayDate value={c.periodStart} /> to <DisplayDate value={c.periodEnd} />: {signed(c.pence)}
              </li>
            ))}
          </ul>
          {canPrepare ? (
            <Button variant="secondary" disabled={pending} onClick={() => run(() => removeVatCorrections(slug))}>
              Take the corrections out
            </Button>
          ) : null}
        </div>
      ) : null}

      {errors.length ? (
        <div className="space-y-2 text-sm">
          <p>
            The books now give different VAT for{" "}
            {errors.length === 1 ? "a return already filed" : `${errors.length} returns already filed`}:
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {errors.map((e) => (
              <li key={e.periodKey}>
                <DisplayDate value={e.periodStart} /> to <DisplayDate value={e.periodEnd} />: {signed(e.pence)}
              </li>
            ))}
          </ul>
          {overLimit ? (
            <Callout tone="warning">
              Together that&apos;s over HMRC&apos;s limit for correcting on this return ({formatGBP(thresholdPence)}),
              so report the errors to HMRC separately on{" "}
              <a href={vat652Url} className="underline" target="_blank" rel="noreferrer">
                form VAT652
              </a>
              .
            </Callout>
          ) : (
            <p className="text-muted">
              It&apos;s within HMRC&apos;s limit for this return ({formatGBP(thresholdPence)}), so you can correct it
              here: the net amount goes in Box {errorTotal + includedTotal < 0 ? 4 : 1}. Only correct careless
              mistakes this way. Report deliberate errors to HMRC on{" "}
              <a href={vat652Url} className="underline" target="_blank" rel="noreferrer">
                form VAT652
              </a>
              .
            </p>
          )}
          {!canInclude ? (
            <p className="text-muted">You can add the correction once this period has ended.</p>
          ) : canPrepare && !overLimit ? (
            <Button disabled={pending} onClick={() => run(() => includeVatCorrections(slug))}>
              Correct on this return
            </Button>
          ) : null}
        </div>
      ) : null}
      <FieldError>{error}</FieldError>
    </Card>
  );
}
