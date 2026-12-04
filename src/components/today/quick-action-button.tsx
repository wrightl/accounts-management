"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { markDeadlineDone } from "@/actions/deadlines";
import { sendInvoiceReminderNow } from "@/actions/invoice-chase";
import { createInvoiceFromOrder } from "@/actions/orders";
import type { ActionResult } from "@/actions/result";
import { buttonClasses } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-store";
import type { TodayQuickAction } from "@/lib/today/rank";

/** What the button says, and what it says while it works. */
export function quickActionLabels(action: TodayQuickAction): { label: string; pending: string } {
  switch (action.type) {
    case "remind":
      return { label: "Send reminder", pending: "Sending…" };
    case "invoice_milestone":
      return { label: "Create invoice", pending: "Creating…" };
    case "deadline_done":
      return { label: "Already done", pending: "Saving…" };
  }
}

function run(action: TodayQuickAction): Promise<ActionResult> {
  switch (action.type) {
    case "remind":
      return sendInvoiceReminderNow(action.invoiceId);
    case "invoice_milestone": {
      const form = new FormData();
      form.set("mode", "milestone");
      form.set("milestoneId", action.milestoneId);
      return createInvoiceFromOrder(action.orderId, form);
    }
    case "deadline_done":
      return markDeadlineDone(action.deadlineKind, action.dueDate);
  }
}

const DONE: Record<TodayQuickAction["type"], string> = {
  remind: "Reminder sent.",
  invoice_milestone: "Draft invoice created. Check it, then send it.",
  deadline_done: "Marked as done. You can undo this on Deadlines.",
};

/**
 * Finishes a Today item where it is, using the same action as the page it
 * links to. A new invoice is only a draft, so it opens for checking.
 */
export function QuickActionButton({
  action,
  title,
  strong,
}: {
  action: TodayQuickAction;
  title: string;
  /** Only the most important item gets the strong button. */
  strong: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { label, pending: working } = quickActionLabels(action);
  return (
    <>
      <button
        type="button"
        className={buttonClasses(strong ? "secondary" : "ghost", "px-4")}
        aria-label={`${label}: ${title}`}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await run(action);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setError(null);
            toast(DONE[action.type]);
            if (action.type === "invoice_milestone" && result.id) {
              router.push(`/invoices/${result.id}`);
            } else {
              router.refresh();
            }
          })
        }
      >
        {pending ? working : label}
      </button>
      {error ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
