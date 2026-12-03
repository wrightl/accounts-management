"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { syncAllBankFeedsNowAction, syncBankFeedNowAction } from "@/actions/bank-feeds";
import { Button } from "@/components/ui/button";

/** Fetch new transactions now: one connection, or all of the company's when none is given. */
export function SyncNowButton({ connectionId, disabled = false }: { connectionId?: string; disabled?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  function sync() {
    setMessage(null);
    startTransition(async () => {
      const result = connectionId ? await syncBankFeedNowAction(connectionId) : await syncAllBankFeedsNowAction();
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      const found = result.inserted === 0 ? "No new transactions." : `${result.inserted} new ${result.inserted === 1 ? "transaction" : "transactions"}.`;
      const dupes = result.possibleDuplicates ? ` ${result.possibleDuplicates} may be duplicates; check them below.` : "";
      const changed = result.changedForReview
        ? ` ${result.changedForReview} changed by the bank ${result.changedForReview === 1 ? "needs" : "need"} checking below.`
        : "";
      setMessage({ tone: "ok", text: found + dupes + changed });
      router.refresh();
    });
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" disabled={pending || disabled} onClick={sync}>
        <RefreshCw className={pending ? "h-4 w-4 animate-spin motion-reduce:animate-none" : "h-4 w-4"} aria-hidden />
        {pending ? "Syncing…" : "Sync now"}
      </Button>
      {message ? (
        <span role="status" className={message.tone === "error" ? "text-sm text-destructive" : "text-sm text-muted"}>
          {message.text}
        </span>
      ) : null}
    </span>
  );
}
