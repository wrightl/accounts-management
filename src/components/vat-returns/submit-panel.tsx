"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { submitVatReturnAction } from "@/actions/vat-returns";
import { useAlert } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldError } from "@/components/ui/form";
import type { VatBoxes } from "@/lib/vat-return/calc";

export function SubmitPanel({
  slug,
  boxes,
  netVatText,
  declaration,
  blocked,
  environment,
}: {
  slug: string;
  /** The boxes on screen; the server checks they still match before sending. */
  boxes: VatBoxes;
  /** "£1,234.56 to pay" or "£12.00 back", for the confirmation. */
  netVatText: string;
  declaration: string;
  /** Why it can't be submitted yet, or null when it can. */
  blocked: string | null;
  environment: "sandbox" | "production";
}) {
  const router = useRouter();
  const { confirm } = useAlert();
  const [declared, setDeclared] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const ok = await confirm({
      title: "Submit to HMRC",
      message: `Send this VAT return to HMRC${environment === "sandbox" ? "'s sandbox" : ""}? Net VAT: ${netVatText}. Once HMRC accepts it, it can't be withdrawn and the books are locked to the end of the period.`,
      confirmLabel: "Submit",
    });
    if (!ok) return;
    setError(null);
    startTransition(async () => {
      const result = await submitVatReturnAction(slug, boxes, declared);
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      router.push(`/vat-returns/${slug}/receipt`);
    });
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-display text-lg font-semibold">Submit to HMRC</h2>
      {blocked ? (
        <p className="text-sm">{blocked}</p>
      ) : (
        <>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={declared}
              onChange={(e) => setDeclared(e.target.checked)}
              disabled={pending}
              className="mt-1"
            />
            <span>{declaration}</span>
          </label>
          <Button type="button" disabled={!declared || pending} onClick={submit}>
            <Send className="h-4 w-4" />
            {pending ? "Sending to HMRC…" : "Submit to HMRC"}
          </Button>
        </>
      )}
      <FieldError>{error}</FieldError>
    </Card>
  );
}
