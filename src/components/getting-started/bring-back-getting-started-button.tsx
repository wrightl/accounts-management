"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { showGettingStarted } from "@/actions/getting-started";
import { Button } from "@/components/ui/button";

/** Settings → bring Getting started back to the menu, and open it. */
export function BringBackGettingStartedButton() {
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
            const result = await showGettingStarted();
            if (!result.ok) {
              setError(result.error);
              return;
            }
            router.push("/welcome");
          })
        }
      >
        Bring back Getting started
      </Button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
