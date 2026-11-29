"use client";

import { Calculator } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { refreshItsaCalculationAction, triggerItsaCalculationAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";

/** HMRC needs a few seconds to work a calculation out, so a pending one is fetched after a short wait. */
const WAIT_MS = 6_000;
/** Tries before leaving it for the next visit, about half a minute in all. */
const MAX_TRIES = 5;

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
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const attempt = () => {
      timer = setTimeout(async () => {
        tries++;
        const result = await refreshItsaCalculationAction(pendingCalculationId);
        if (stopped) return;
        if (!result.ok) setError(result.error);
        else if (result.status === "ready") router.refresh();
        else if (tries < MAX_TRIES) attempt();
        else setError("HMRC is taking a while. Reload the page in a minute to see the calculation.");
      }, WAIT_MS);
    };
    attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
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
