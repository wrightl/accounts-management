"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveNinoAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/form";

/** The owner's National Insurance number, which HMRC's Income Tax APIs need. Shown masked once saved. */
export function NinoForm({ masked, canEdit }: { masked: string | null; canEdit: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(!masked);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(form: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await saveNinoAction(String(form.get("nino") ?? ""));
      if (!result.ok) {
        setError(result.error ?? "Couldn't save.");
        return;
      }
      setEditing(false);
      router.refresh();
    });
  }

  if (!editing || !canEdit) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          National Insurance number: <strong>{masked ?? "not added"}</strong>
        </span>
        {canEdit ? (
          <Button type="button" variant="ghost" onClick={() => setEditing(true)}>
            Change
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <form action={submit} className="space-y-2">
      <Label htmlFor="nino">Your National Insurance number</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id="nino"
          name="nino"
          autoComplete="off"
          placeholder="AB 12 34 56 C"
          className="max-w-xs uppercase"
          disabled={pending}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "nino-error" : undefined}
        />
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
        {masked ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted">
        HMRC uses it to find your Income Tax record. Changing it clears what Alfa fetched from HMRC for the old number.
      </p>
      <FieldError id="nino-error">{error}</FieldError>
    </form>
  );
}
