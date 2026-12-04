"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { grantSupportAccessAction, revokeSupportAccessAction } from "@/actions/support";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { FieldError, Input, Label } from "@/components/ui/form";
import { toast } from "@/components/ui/toast";
import { DisplayDate } from "@/components/date-format-provider";

export interface ActiveSupportGrant {
  expiresAt: string;
  createdAt: string;
  firstUsedAt: string | null;
}

/** Settings, Security: let Alfa support see the books for a while, or stop it. */
export function SupportAccessForm({ active }: { active: ActiveSupportGrant | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (active) {
    return (
      <div className="space-y-4">
        <Callout tone="warning" title="Support can see your books">
          Alfa support can look at your books, read-only, until{" "}
          <DisplayDate value={new Date(active.expiresAt)} withTime />.{" "}
          {active.firstUsedAt ? (
            <>
              They first opened them at{" "}
              <DisplayDate value={new Date(active.firstUsedAt)} withTime />. Every page
              they open is in the audit log.
            </>
          ) : (
            "They haven't opened them yet."
          )}
        </Callout>
        <FieldError id="support-error">{error}</FieldError>
        <Button
          type="button"
          variant="secondary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const result = await revokeSupportAccessAction();
              if (!result.ok) {
                setError(result.error);
                return;
              }
              toast("Support access turned off.");
              router.refresh();
            })
          }
        >
          {pending ? "Turning off…" : "Turn off support access"}
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          setError(null);
          const result = await grantSupportAccessAction(formData);
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("Support can now see your books.");
          router.refresh();
        });
      }}
    >
      <fieldset>
        <legend className="mb-1.5 block text-sm font-medium text-foreground">
          Let Alfa support see your books for
        </legend>
        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="duration" value="24h" defaultChecked disabled={pending} />
            24 hours
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="duration" value="7d" disabled={pending} />
            7 days
          </label>
        </div>
      </fieldset>
      <div>
        <Label htmlFor="support-reason">What do you need help with? (optional)</Label>
        <Input id="support-reason" name="reason" maxLength={500} disabled={pending} />
      </div>
      <FieldError id="support-error">{error}</FieldError>
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Let support see my books"}
      </Button>
    </form>
  );
}
