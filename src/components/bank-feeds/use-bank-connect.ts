"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  completeBankFeedConnectAction,
  reconfirmBankFeedAction,
  startBankFeedConnectAction,
} from "@/actions/bank-feeds";
import {
  forgetPendingLink,
  rememberPendingLink,
  runPlaidLink,
  type LinkOutcome,
  type PendingLink,
} from "@/components/bank-feeds/plaid-link";

/**
 * Connect a bank (or reconfirm an existing connection) through Plaid Link,
 * then go where the person picks up: choosing accounts for a new
 * connection, or back to Bank feeds after a reconfirmation.
 */
export function useBankConnect() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  async function finish(link: PendingLink, outcome: LinkOutcome) {
    forgetPendingLink();
    if (outcome.kind === "exit") {
      if (outcome.message) setError(outcome.message);
      return;
    }
    const result = link.connectionId
      ? await reconfirmBankFeedAction(link.connectionId)
      : await completeBankFeedConnectAction(outcome.publicToken);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.push(link.connectionId ? "/settings/bank-feeds?feed=reconfirmed" : `/settings/bank-feeds/${result.id}`);
  }

  /** Start Link from a button. */
  function connect(connectionId?: string) {
    setError(null);
    startTransition(async () => {
      const started = await startBankFeedConnectAction(connectionId);
      if (!started.ok) {
        setError(started.error);
        return;
      }
      const link = { linkToken: started.linkToken, connectionId: connectionId ?? null };
      rememberPendingLink(link);
      try {
        await finish(link, await runPlaidLink(link.linkToken));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Plaid Link couldn't be opened.");
      }
    });
  }

  /** Carry on after the bank sends the person back mid-way through Link. */
  function resume(link: PendingLink, receivedRedirectUri: string) {
    setError(null);
    startTransition(async () => {
      try {
        await finish(link, await runPlaidLink(link.linkToken, receivedRedirectUri));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Plaid Link couldn't be opened.");
      }
    });
  }

  return { connect, resume, pending, error };
}
