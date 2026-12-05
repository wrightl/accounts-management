"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { finishFirstWin } from "@/actions/first-win";
import { Button } from "@/components/ui/button";
import type { FirstWinPath } from "@/lib/first-win/paths";

/** Opens the page with the result, and records the first win. */
export function FinishFirstWinButton({
  path,
  label,
  disabled,
}: {
  path: Exclude<FirstWinPath, "get_paid">;
  label: string;
  disabled: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        type="button"
        disabled={disabled || pending}
        onClick={() =>
          startTransition(async () => {
            const result = await finishFirstWin(path);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            if (result.href) router.push(result.href);
          })
        }
      >
        {pending ? "Opening…" : label}
      </Button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
