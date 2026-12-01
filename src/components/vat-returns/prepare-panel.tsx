"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { clearVatReturnPreparation, prepareVatReturn } from "@/actions/vat-returns";
import { DisplayDate } from "@/components/date-format-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { FieldError, Label, Textarea } from "@/components/ui/form";

export function PreparePanel({
  slug,
  canPrepare,
  blocked,
  prepared,
  changedBoxes,
}: {
  slug: string;
  canPrepare: boolean;
  /** Why it can't be prepared yet, or null when it can. */
  blocked: string | null;
  prepared: { preparedBy: string | null; preparedAt: string; note: string | null } | null;
  /** Boxes whose figure has moved since it was prepared. */
  changedBoxes: number[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) setError(result.error ?? "Something went wrong.");
      else {
        setNote("");
        router.refresh();
      }
    });
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-display text-lg font-semibold">{prepared ? "Prepared" : "Prepare this return"}</h2>
      {prepared ? (
        <div className="space-y-2 text-sm">
          <p>
            Prepared{prepared.preparedBy ? ` by ${prepared.preparedBy}` : ""} on{" "}
            <DisplayDate value={new Date(prepared.preparedAt)} withTime />.
          </p>
          {prepared.note ? <p className="whitespace-pre-line text-muted">{prepared.note}</p> : null}
          {changedBoxes.length ? (
            <Callout tone="warning">
              {changedBoxes.length === 1 ? "Box" : "Boxes"} {changedBoxes.join(", ")}{" "}
              {changedBoxes.length === 1 ? "has" : "have"} changed since this was prepared. Check the figures and
              prepare it again.
            </Callout>
          ) : (
            <p className="text-muted">The figures haven&apos;t changed since.</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">
          Check the boxes, then mark the return as prepared. Alfa keeps the figures as they are now, so whoever
          submits it can see if anything changes before then.
        </p>
      )}

      {canPrepare ? (
        <>
          {blocked ? (
            <p className="text-sm">{blocked}</p>
          ) : (
            <div>
              <Label htmlFor="vat-return-note">Note for whoever submits it (optional)</Label>
              <Textarea
                id="vat-return-note"
                value={note}
                maxLength={2000}
                onChange={(e) => setNote(e.target.value)}
                disabled={pending}
                className="mt-1"
              />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {blocked ? null : (
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() => run(() => prepareVatReturn(slug, note))}
              >
                {pending ? "Saving…" : prepared ? "Prepare again" : "Mark as prepared"}
              </Button>
            )}
            {prepared ? (
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => run(() => clearVatReturnPreparation(slug))}
              >
                Take back
              </Button>
            ) : null}
          </div>
          <FieldError>{error}</FieldError>
        </>
      ) : null}
    </Card>
  );
}
