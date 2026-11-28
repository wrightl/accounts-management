"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { submitQuarterlyUpdateAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { FieldError } from "@/components/ui/form";

/**
 * Send this quarter's figures to HMRC (roadmap item 19, PR 3). The body the
 * person is looking at goes back to the server, which refuses if the figures
 * have changed since.
 */
export function SubmitUpdatePanel({ slug, body }: { slug: string; body: unknown }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [confirming, setConfirming] = useState(false);

  function send() {
    setError(null);
    startTransition(async () => {
      const result = await submitQuarterlyUpdateAction(slug, body);
      if (!result.ok) {
        setError(result.error ?? "Couldn't send the update.");
        router.refresh();
        return;
      }
      setSent(true);
      router.refresh();
    });
  }

  if (sent) return <Callout tone="success">HMRC has received this update. A receipt is on its way by email.</Callout>;

  return (
    <div className="space-y-3">
      {confirming ? (
        <>
          <p className="text-sm">
            Alfa will send HMRC the figures above for the tax year so far. If anything changes later, it goes into the
            next quarter&apos;s update.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={pending} onClick={send}>
              <Send className="h-4 w-4" />
              {pending ? "Sending…" : "Send to HMRC"}
            </Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button type="button" onClick={() => setConfirming(true)}>
          <Send className="h-4 w-4" />
          Send this update
        </Button>
      )}
      <FieldError>{error}</FieldError>
    </div>
  );
}
