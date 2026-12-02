"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { linkItsaBusinessAction, syncItsaAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";

/** "Check with HMRC now" for Income Tax, for admins. */
export function ItsaSyncButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await syncItsaAction();
            if (!result.ok) setError(result.error ?? "Couldn't check with HMRC.");
            else router.refresh();
          });
        }}
      >
        <RefreshCw className="h-4 w-4" />
        {pending ? "Checking…" : "Check with HMRC now"}
      </Button>
      <FieldError>{error}</FieldError>
    </div>
  );
}

/** Pick which of the owner's self-employments these books are for. */
export function ItsaBusinessChooser({
  businesses,
  canEdit,
}: {
  businesses: Array<{ businessId: string; name: string; linked: boolean }>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <ul className="space-y-2 text-sm">
        {businesses.map((b) => (
          <li key={b.businessId} className="flex flex-wrap items-center gap-3">
            <span>{b.name}</span>
            {b.linked ? (
              <span className="rounded bg-success/15 px-2 py-0.5 text-xs text-success">These books</span>
            ) : canEdit ? (
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setError(null);
                  startTransition(async () => {
                    const result = await linkItsaBusinessAction(b.businessId);
                    if (!result.ok) setError(result.error ?? "Couldn't save.");
                    router.refresh();
                  });
                }}
              >
                Use for these books
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <FieldError>{error}</FieldError>
    </div>
  );
}
