"use client";

import { useState, useTransition } from "react";
import { acceptTerms } from "@/actions/legal";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";

export function AcceptTermsForm({ next }: { next: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        startTransition(async () => {
          const result = await acceptTerms(formData);
          if (result && !result.ok) setError(result.error);
        });
      }}
    >
      <input type="hidden" name="next" value={next} />
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="agree"
          required
          disabled={pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "agree-error" : undefined}
          className="mt-1"
        />
        <span>
          I agree to the Terms of Service, including the data processing terms, and have read the
          Privacy Notice
        </span>
      </label>
      <FieldError id="agree-error">{error}</FieldError>
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Continue"}
      </Button>
    </form>
  );
}
