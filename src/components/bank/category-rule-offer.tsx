"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { declineCategoryRuleAction, saveCategoryRuleAction } from "@/actions/category-rules";
import { buttonClasses } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-store";
import type { CategoryRuleOffer } from "@/lib/bank/category-rules";

function payments(n: number): string {
  return n === 1 ? "1 other payment" : `${n} other payments`;
}

/** The question, in words, so the screen and its tests say the same. */
export function categoryRuleQuestion(offer: CategoryRuleOffer): { question: string; detail: string } {
  const question = `Always put payments to ${offer.payeeLabel} in ${offer.categoryLabel}?`;
  const parts: string[] = [];
  if (offer.otherCount > 0) parts.push(`This also changes ${payments(offer.otherCount)}.`);
  if (offer.lockedCount > 0) {
    parts.push(
      offer.lockedCount === 1
        ? "1 payment in a locked period stays as it is."
        : `${offer.lockedCount} payments in a locked period stay as they are.`,
    );
  }
  if (offer.replaces) parts.push("This replaces your earlier rule for this payee.");
  if (parts.length === 0) parts.push("New payments to them will be put there for you.");
  return { question, detail: parts.join(" ") };
}

/**
 * After someone changes a payment's category: offer to do the same for this
 * payee every time. Nothing changes until they say Yes.
 */
export function CategoryRuleOfferPrompt({
  offer,
  onDone,
}: {
  offer: CategoryRuleOffer;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { question, detail } = categoryRuleQuestion(offer);

  const run = <R extends { ok: boolean; error?: string }>(
    action: () => Promise<R>,
    message?: (r: R) => string,
  ) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error ?? "That didn't work. Try again.");
        return;
      }
      if (message) toast(message(result));
      onDone();
      router.refresh();
    });
  };

  return (
    <div role="group" aria-label="Make this a rule" className="mt-2 max-w-xs rounded-xl bg-wash p-3 text-xs">
      <p className="font-medium text-foreground">{question}</p>
      <p className="mt-1 text-muted">{detail}</p>
      <div className="mt-2 flex flex-wrap gap-1">
        <button
          type="button"
          disabled={pending}
          className={buttonClasses("secondary", "px-3 py-1 text-xs")}
          onClick={() =>
            run(
              () => saveCategoryRuleAction(offer.transactionId),
              (r) =>
                "changed" in r && r.changed > 0
                  ? `Rule saved. ${r.changed === 1 ? "1 payment" : `${r.changed} payments`} changed.`
                  : "Rule saved.",
            )
          }
        >
          Yes
        </button>
        <button
          type="button"
          disabled={pending}
          className={buttonClasses("ghost", "px-3 py-1 text-xs")}
          onClick={onDone}
        >
          Just this once
        </button>
        <button
          type="button"
          disabled={pending}
          className={buttonClasses("ghost", "border-transparent px-3 py-1 text-xs")}
          onClick={() => run(() => declineCategoryRuleAction(offer.transactionId))}
        >
          Not for this payee
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
