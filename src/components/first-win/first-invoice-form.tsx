"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { createFirstInvoice } from "@/actions/first-win";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/form";
import { useFieldErrors } from "@/components/ui/use-field-errors";

/** "Get paid": the client and the invoice on one screen. */
export function FirstInvoiceForm() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { fieldErrors, error, clearField, applyActionResult } = useFieldErrors();

  function field(name: string, label: string, props: React.ComponentProps<typeof Input> = {}, required = true) {
    return (
      <div>
        <Label htmlFor={name} required={required}>
          {label}
        </Label>
        <Input
          id={name}
          name={name}
          disabled={pending}
          aria-invalid={Boolean(fieldErrors[name])}
          aria-describedby={fieldErrors[name] ? `${name}-error` : undefined}
          onChange={() => clearField(name)}
          {...props}
        />
        <FieldError id={`${name}-error`}>{fieldErrors[name]}</FieldError>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const formData = new FormData(e.currentTarget);
        startTransition(async () => {
          const result = await createFirstInvoice(formData);
          if (!applyActionResult(result) || !result.ok) return;
          if (result.href) router.push(result.href);
        });
      }}
    >
      {field("clientName", "Who is it for?", { placeholder: "A person or a business", autoComplete: "off" })}
      {field("clientEmail", "Their email (optional)", { type: "email", autoComplete: "off" }, false)}
      {field("description", "What is it for?", { placeholder: "For example, website design in March" })}
      {field("amount", "How much, before VAT?", { inputMode: "decimal", placeholder: "£" })}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Making your invoice…" : "Make the invoice"}
      </Button>
      <p className="text-xs text-muted">
        It&apos;s saved as a draft. You check it, and send it when you&apos;re ready.
      </p>
    </form>
  );
}
