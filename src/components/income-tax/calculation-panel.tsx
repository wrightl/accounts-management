"use client";

import { Calculator } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { refreshItsaCalculationAction, triggerItsaCalculationAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";

/** HMRC needs a few seconds to work a calculation out, so a pending one is fetched after a short wait. */
const WAIT_MS = 6_000;

/**
 * Fetches a pending calculation once HMRC has had time to work it out, and
 * asks HMRC for a new one on request (roadmap item 19, PR 4). Admins only.
 */
export function CalculationActions({
  taxYear,
  pendingCalculationId,
}: {
  taxYear: string;
  pendingCalculationId: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pendingCalculationId) return;
    const timer = setTimeout(() => {
      startTransition(async () => {
        const result = await refreshItsaCalculationAction(pendingCalculationId);
        if (!result.ok) setError(result.error ?? "Couldn't fetch the calculation.");
        else router.refresh();
      });
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [pendingCalculationId, router]);

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await triggerItsaCalculationAction(taxYear);
            if (!result.ok) setError(result.error ?? "HMRC wouldn't work out a calculation.");
            router.refresh();
          });
        }}
      >
        <Calculator className="h-4 w-4" />
        {pending ? "Asking HMRC…" : "Ask HMRC for a new calculation"}
      </Button>
      <FieldError>{error}</FieldError>
    </div>
  );
}
