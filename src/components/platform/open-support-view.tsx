"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { openSupportView } from "@/actions/support";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";

/** Platform portal: open a company the company's admin has let support see. */
export function OpenSupportViewButton({ companyId }: { companyId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const result = await openSupportView(companyId);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            router.push("/dashboard");
            router.refresh();
          })
        }
      >
        {pending ? "Opening…" : "Open as support (read-only)"}
      </Button>
      <FieldError id="open-support-error">{error}</FieldError>
    </div>
  );
}
