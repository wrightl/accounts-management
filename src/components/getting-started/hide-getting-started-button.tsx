"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { hideGettingStarted } from "@/actions/getting-started";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-store";

/** "I'm comfortable with Alfa": hides Getting started for this person and goes to the dashboard. */
export function HideGettingStartedButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await hideGettingStarted();
            if (!result.ok) {
              setError(result.error);
              return;
            }
            toast("Getting started is hidden. Bring it back any time from Settings.");
            router.push("/dashboard");
          })
        }
      >
        I&apos;m comfortable with Alfa, hide Getting started
      </Button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
