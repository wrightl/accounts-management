import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { bankConnections } from "@/db/schema";
import { appBaseUrl } from "@/lib/billing/stripe";
import { getEntitlements } from "@/lib/billing/entitlements";
import { notifyBankFeedAttention } from "@/lib/bank/feeds/notify";
import type { BankFeedProvider, FeedWebhookEvent } from "@/lib/bank/feeds/types";

export const BANK_FEEDS_WEBHOOK_PATH = "/api/bank-feeds/webhook";

/**
 * The webhook address given to Plaid for a company's connections. It names
 * the company, so the connection is looked up within that company only; the
 * signed body proves the event itself came from Plaid.
 */
export function bankFeedsWebhookUrl(companyId: string): string {
  return `${appBaseUrl()}${BANK_FEEDS_WEBHOOK_PATH}?company=${encodeURIComponent(companyId)}`;
}

export type WebhookOutcome =
  | { action: "sync"; connectionId: string }
  | { action: "updated"; connectionId: string }
  | { action: "ignored"; reason: string };

/**
 * Act on a verified webhook for one company's connection. Returns "sync"
 * when the caller should sync the connection (after responding, so Plaid
 * isn't kept waiting); everything else is done here.
 */
export async function handleBankFeedWebhook(input: {
  companyId: string;
  provider: BankFeedProvider;
  event: FeedWebhookEvent;
}): Promise<WebhookOutcome> {
  const { companyId, event } = input;
  if (event.kind === "ignored") return { action: "ignored", reason: event.code };
  if (!event.externalId) return { action: "ignored", reason: "no connection id" };

  const db = getDb();
  const [connection] = await db
    .select()
    .from(bankConnections)
    .where(
      and(
        eq(bankConnections.companyId, companyId),
        eq(bankConnections.provider, input.provider.id),
        eq(bankConnections.externalId, event.externalId),
        isNull(bankConnections.revokedAt),
      ),
    )
    .limit(1);
  if (!connection) return { action: "ignored", reason: "unknown connection" };
  const where = and(eq(bankConnections.id, connection.id), eq(bankConnections.companyId, companyId));

  switch (event.kind) {
    case "sync_available": {
      if (connection.status === "reauth_required") return { action: "ignored", reason: "waiting for reauth" };
      if (!(await getEntitlements(companyId)).liveBankFeed) return { action: "ignored", reason: "not entitled" };
      return { action: "sync", connectionId: connection.id };
    }
    case "reauth": {
      if (connection.status === "reauth_required") return { action: "updated", connectionId: connection.id };
      await db
        .update(bankConnections)
        .set({ status: "reauth_required", lastErrorCode: event.code, lastErrorMessage: "The bank needs you to sign in again" })
        .where(where);
      await notifyBankFeedAttention({
        companyId,
        connectionId: connection.id,
        institutionName: connection.institutionName,
        reason: "reauth",
      });
      return { action: "updated", connectionId: connection.id };
    }
    case "consent_expiring": {
      if (event.consentExpiresAt) {
        await db.update(bankConnections).set({ consentExpiresAt: event.consentExpiresAt }).where(where);
      }
      return { action: "updated", connectionId: connection.id };
    }
    case "repaired": {
      await db
        .update(bankConnections)
        .set({ status: "active", lastErrorCode: null, lastErrorMessage: null, consecutiveFailures: 0, nextSyncAfter: null })
        .where(where);
      // The connection is healthy again whatever the plan; only sync if it includes feeds.
      if (!(await getEntitlements(companyId)).liveBankFeed) return { action: "updated", connectionId: connection.id };
      return { action: "sync", connectionId: connection.id };
    }
  }
}
