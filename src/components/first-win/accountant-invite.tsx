"use client";

import { useState, useTransition } from "react";
import { inviteAccountant } from "@/actions/first-win";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/form";
import { useFieldErrors } from "@/components/ui/use-field-errors";

/**
 * "Do you have an accountant?": one email field and Not now. Not now only
 * hides it here; the invite stays on the getting-started checklist.
 */
export function AccountantInvite() {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<"open" | "sent" | "hidden">("open");
  const { fieldErrors, error, clearField, applyActionResult } = useFieldErrors();

  if (state === "hidden") return null;
  if (state === "sent") {
    return (
      <p role="status" className="rounded-xl bg-wash px-4 py-3 text-sm">
        Invite sent. You&apos;ll get a notification when your accountant accepts.
      </p>
    );
  }

  return (
    <section aria-labelledby="accountant-invite" className="rounded-2xl border border-border bg-surface p-5">
      <h2 id="accountant-invite" className="font-display text-base font-semibold">
        Do you have an accountant?
      </h2>
      <p className="mt-1 text-sm text-muted">
        Invite them now and they&apos;ll see your books as you go.
      </p>
      <form
        noValidate
        className="mt-3 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const formData = new FormData(e.currentTarget);
          startTransition(async () => {
            const result = await inviteAccountant(formData);
            if (applyActionResult(result) && result.ok) setState("sent");
          });
        }}
      >
        <Label htmlFor="accountantEmail">Their email</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="accountantEmail"
            name="email"
            type="email"
            autoComplete="off"
            className="min-w-0 flex-1"
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? "accountantEmail-error" : undefined}
            onChange={() => clearField("email")}
          />
          <Button type="submit" variant="secondary" disabled={pending}>
            {pending ? "Sending…" : "Invite"}
          </Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => setState("hidden")}>
            Not now
          </Button>
        </div>
        <FieldError id="accountantEmail-error">{fieldErrors.email}</FieldError>
        {error && !fieldErrors.email ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}
