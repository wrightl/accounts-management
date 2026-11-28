"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveQualifyingIncomeAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/form";

/**
 * The in-scope check for Making Tax Digital for Income Tax (roadmap item 19):
 * income from self-employment and property, before expenses, for each tax
 * year that decides when MTD starts.
 */
export function MtdCheckForm({
  years,
  values,
  canEdit,
}: {
  /** Tax years with their words and threshold, oldest first; the last is the current year. */
  years: Array<{ taxYear: string; words: string; threshold: string; startsOn: string; current: boolean }>;
  /** Pounds as saved, by tax year. */
  values: Record<string, string>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function submit(form: FormData) {
    setError(null);
    setSaved(false);
    const input: Record<string, string> = {};
    for (const y of years) input[y.taxYear] = String(form.get(y.taxYear) ?? "");
    startTransition(async () => {
      const result = await saveQualifyingIncomeAction(input);
      if (!result.ok) {
        setError(result.error ?? "Couldn't save.");
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <form action={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {years.map((y) => (
          <div key={y.taxYear}>
            <Label htmlFor={`mtd-${y.taxYear}`}>
              {y.words} tax year{y.current ? " (so far, or what you expect)" : ""}
            </Label>
            <Input
              id={`mtd-${y.taxYear}`}
              name={y.taxYear}
              inputMode="decimal"
              placeholder="£"
              defaultValue={values[y.taxYear] ?? ""}
              disabled={!canEdit || pending}
            />
            <p className="mt-1 text-xs text-muted">
              Over {y.threshold} means MTD from <span className="whitespace-nowrap">{y.startsOn}</span>.
            </p>
          </div>
        ))}
      </div>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? "Checking…" : "Check"}
          </Button>
          {saved ? <span className="text-sm text-muted">Saved.</span> : null}
        </div>
      ) : null}
      <FieldError>{error}</FieldError>
    </form>
  );
}
