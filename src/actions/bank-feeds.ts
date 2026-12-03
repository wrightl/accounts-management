"use server";

import { after } from "next/server";
import { mutate, mutateWide } from "@/lib/mutate";
import { bankFeedProvider } from "@/lib/bank/feeds/config";
import { BankConnectionError, revokeBankConnection } from "@/lib/bank/feeds/connections";
import {
  completeBankFeedLink,
  linkBankFeedAccounts,
  reconfirmBankConnection,
  startBankFeedLink,
  syncBankFeedNow,
  syncCompanyBankFeedsNow,
  type LinkChoice,
} from "@/lib/bank/feeds/connect";
import { acceptBankRevision, keepAlfaVersion } from "@/lib/bank/feeds/changes";
import { clearPossibleDuplicate } from "@/lib/bank/feeds/duplicates";
import { syncBankConnection } from "@/lib/bank/feeds/sync";
import { BankFeedError } from "@/lib/bank/feeds/types";
import type { ActionResult } from "@/actions/result";

const PATHS = ["/settings/bank-feeds", "/transactions"];

/** What to tell the person when a feed step fails; unexpected errors are rethrown. */
function failure(err: unknown): { ok: false; error: string } {
  if (err instanceof BankConnectionError) return { ok: false, error: err.message };
  if (err instanceof BankFeedError) {
    return {
      ok: false,
      error:
        err.kind === "retry"
          ? "Your bank or Plaid didn't answer. Try again in a few minutes."
          : "Plaid couldn't complete that. Try again, or contact support if it keeps happening.",
    };
  }
  throw err;
}

/** Run the first import after the response, so the person isn't kept waiting for months of history. */
function syncInBackground(companyId: string, connectionId: string, actorUserId: string) {
  after(async () => {
    try {
      await syncBankConnection({
        companyId,
        connectionId,
        trigger: "initial",
        provider: bankFeedProvider(),
        actorUserId,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "bank_feed_initial_sync_failed",
          connectionId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  });
}

/**
 * A token to open Plaid Link with. Pass `connectionId` to sign in again or
 * reconfirm consent on an existing connection.
 */
export async function startBankFeedConnectAction(
  connectionId?: string,
): Promise<{ ok: true; linkToken: string } | { ok: false; error: string }> {
  return mutateWide("accounts:write", async ({ companyId, localUserId }) => {
    try {
      const { linkToken } = await startBankFeedLink({ companyId, userId: localUserId, connectionId });
      return { ok: true as const, linkToken };
    } catch (err) {
      return failure(err);
    }
  });
}

/** Plaid Link finished a new connection: store it, then the person picks which accounts to link. */
export async function completeBankFeedConnectAction(publicToken: string): Promise<ActionResult> {
  if (typeof publicToken !== "string" || !publicToken.trim()) {
    return { ok: false, error: "Plaid didn't return a connection. Try again." };
  }
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        const { connectionId } = await completeBankFeedLink({ companyId, userId: localUserId, publicToken });
        return { ok: true as const, id: connectionId };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

/** Plaid Link finished signing in again or reconfirming consent on an existing connection. */
export async function reconfirmBankFeedAction(connectionId: string): Promise<ActionResult> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        await reconfirmBankConnection({ companyId, userId: localUserId, connectionId });
        // Catch up on anything missed while consent had lapsed.
        syncInBackground(companyId, connectionId, localUserId);
        return { ok: true as const, id: connectionId };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

function parseChoices(raw: unknown): LinkChoice[] | null {
  if (!Array.isArray(raw)) return null;
  const choices: LinkChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const { externalAccountId, target, feedStartDate } = item as Record<string, unknown>;
    if (typeof externalAccountId !== "string" || !externalAccountId) return null;
    let parsedTarget: LinkChoice["target"];
    if (target === "skip" || target === "new") parsedTarget = target;
    else if (target && typeof target === "object" && typeof (target as { bankAccountId?: unknown }).bankAccountId === "string") {
      parsedTarget = { bankAccountId: (target as { bankAccountId: string }).bankAccountId };
    } else return null;
    if (feedStartDate !== undefined && feedStartDate !== null && (typeof feedStartDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(feedStartDate))) {
      return null;
    }
    choices.push({ externalAccountId, target: parsedTarget, feedStartDate: feedStartDate as string | null | undefined });
  }
  return choices;
}

/** Link the chosen accounts and start the first import in the background. */
export async function linkBankFeedAccountsAction(connectionId: string, rawChoices: unknown): Promise<ActionResult> {
  const choices = parseChoices(rawChoices);
  if (!choices) return { ok: false, error: "Choose what to do with each account." };
  if (!choices.some((c) => c.target !== "skip")) {
    return { ok: false, error: "Choose at least one account to import." };
  }
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        await linkBankFeedAccounts({ companyId, userId: localUserId, connectionId, choices });
        syncInBackground(companyId, connectionId, localUserId);
        return { ok: true as const, id: connectionId };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

/** Fetch new transactions for one connection now. */
export async function syncBankFeedNowAction(
  connectionId: string,
): Promise<{ ok: true; inserted: number; possibleDuplicates: number; changedForReview: number } | { ok: false; error: string }> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        const result = await syncBankFeedNow({ companyId, userId: localUserId, connectionId });
        return { ok: true as const, ...result };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

/** "Sync now" on Transactions: every connection the company has. */
export async function syncAllBankFeedsNowAction(): Promise<
  { ok: true; inserted: number; possibleDuplicates: number; changedForReview: number } | { ok: false; error: string }
> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        const result = await syncCompanyBankFeedsNow({ companyId, userId: localUserId });
        if (result.errors.length && result.inserted === 0) return { ok: false as const, error: result.errors[0]! };
        return {
          ok: true as const,
          inserted: result.inserted,
          possibleDuplicates: result.possibleDuplicates,
          changedForReview: result.changedForReview,
        };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

/** Stop the feed. Imported transactions stay; the accounts go back to CSV import. */
export async function disconnectBankFeedAction(connectionId: string): Promise<ActionResult> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        await revokeBankConnection({ companyId, connectionId, actorUserId: localUserId, provider: bankFeedProvider() });
        return { ok: true as const, id: connectionId };
      } catch (err) {
        return failure(err);
      }
    },
    { paths: PATHS },
  );
}

/** Someone checked a row flagged as a possible duplicate and it's a real transaction. */
export async function notADuplicateAction(bankTransactionId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const done = await clearPossibleDuplicate(companyId, bankTransactionId);
      return done ? { ok: true } : { ok: false, error: "Transaction not found" };
    },
    {
      paths: ["/transactions"],
      audit: { action: "bank.not_duplicate", entityType: "bank_transaction", entityId: bankTransactionId },
    },
  );
}

/** Take the bank's changed version of a flagged feed row. */
export async function takeBankVersionAction(bankTransactionId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => acceptBankRevision(companyId, bankTransactionId),
    {
      paths: ["/transactions"],
      audit: { action: "bank.feed_change_taken", entityType: "bank_transaction", entityId: bankTransactionId },
    },
  );
}

/** Keep Alfa's version of a feed row the bank changed, and stop flagging it. */
export async function keepAlfaVersionAction(bankTransactionId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const done = await keepAlfaVersion(companyId, bankTransactionId);
      return done ? { ok: true } : { ok: false, error: "Transaction not found" };
    },
    {
      paths: ["/transactions"],
      audit: { action: "bank.feed_change_kept", entityType: "bank_transaction", entityId: bankTransactionId },
    },
  );
}
