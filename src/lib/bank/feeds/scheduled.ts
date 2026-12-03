import "server-only";
import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/db";
import { bankConnections, companies } from "@/db/schema";
import { getEntitlements } from "@/lib/billing/entitlements";
import { bankFeedProvider, bankFeedsEnabled } from "@/lib/bank/feeds/config";
import { notifyBankFeedAttention } from "@/lib/bank/feeds/notify";
import { syncBankConnection } from "@/lib/bank/feeds/sync";
import type { BankFeedProvider } from "@/lib/bank/feeds/types";

/** Error code recorded when the bank's 90-day consent runs out. */
export const CONSENT_EXPIRED = "CONSENT_EXPIRED";

/**
 * Stop at this point and leave the rest for the next run, well inside the
 * function's time limit. Connections that went longest without a sync go
 * first, so nobody is starved.
 */
const DEFAULT_BUDGET_MS = 2 * 60 * 1000;

export interface ScheduledSyncSummary {
  skipped?: string;
  synced: number;
  failed: number;
  expired: number;
  notEntitled: number;
  /** Left for the next run because the time budget ran out. */
  deferred: number;
}

/**
 * Mark connections whose consent has run out as needing reconfirmation, so
 * they stop syncing (nothing is deleted) and people are told. Plaid would
 * refuse them anyway; doing it here means the banner shows on the day.
 */
async function expireLapsedConsents(companyId: string, now: Date): Promise<number> {
  const lapsed = await getDb()
    .update(bankConnections)
    .set({ status: "reauth_required", lastErrorCode: CONSENT_EXPIRED, lastErrorMessage: "The bank's 90-day consent ran out" })
    .where(
      and(
        eq(bankConnections.companyId, companyId),
        isNull(bankConnections.revokedAt),
        inArray(bankConnections.status, ["active", "error"]),
        lte(bankConnections.consentExpiresAt, now),
      ),
    )
    .returning({ id: bankConnections.id, institutionName: bankConnections.institutionName });
  for (const c of lapsed) {
    await notifyBankFeedAttention({ companyId, connectionId: c.id, institutionName: c.institutionName, reason: "expired", now });
  }
  return lapsed.length;
}

/**
 * The daily cron's bank feed step: expire lapsed consents, then sync every
 * live connection that isn't waiting on the person or backing off. Plaid
 * tracks what's changed since the saved cursor, including late edits to
 * transactions already sent, so no overlap window is needed.
 */
export async function syncAllBankFeeds(
  options: { now?: Date; provider?: BankFeedProvider; budgetMs?: number } = {},
): Promise<ScheduledSyncSummary> {
  const summary: ScheduledSyncSummary = { synced: 0, failed: 0, expired: 0, notEntitled: 0, deferred: 0 };
  if (!options.provider && !bankFeedsEnabled()) return { ...summary, skipped: "bank feeds not enabled" };
  const now = options.now ?? new Date();
  const started = Date.now();
  const budget = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const provider = options.provider ?? bankFeedProvider();
  const db = getDb();

  const companyRows = await db.select({ id: companies.id }).from(companies).where(isNull(companies.suspendedAt));

  const due: { companyId: string; id: string; lastSyncedAt: Date | null }[] = [];
  for (const { id: companyId } of companyRows) {
    summary.expired += await expireLapsedConsents(companyId, now);
    const rows = await db
      .select({ id: bankConnections.id, lastSyncedAt: bankConnections.lastSyncedAt })
      .from(bankConnections)
      .where(
        and(
          eq(bankConnections.companyId, companyId),
          isNull(bankConnections.revokedAt),
          inArray(bankConnections.status, ["active", "error"]),
          or(isNull(bankConnections.nextSyncAfter), lte(bankConnections.nextSyncAfter, now)),
        ),
      );
    if (rows.length === 0) continue;
    // A plan that no longer includes feeds keeps its data but stops syncing.
    if (!(await getEntitlements(companyId)).liveBankFeed) {
      summary.notEntitled += rows.length;
      continue;
    }
    due.push(...rows.map((r) => ({ companyId, ...r })));
  }

  // Longest without a sync first (never synced before anything), across companies.
  due.sort((a, b) => (a.lastSyncedAt?.getTime() ?? 0) - (b.lastSyncedAt?.getTime() ?? 0));
  for (const [i, connection] of due.entries()) {
    if (Date.now() - started > budget) {
      summary.deferred = due.length - i;
      break;
    }
    try {
      const result = await syncBankConnection({
        companyId: connection.companyId,
        connectionId: connection.id,
        trigger: "scheduled",
        provider,
      });
      if (result.ok) summary.synced++;
      else summary.failed++;
    } catch (err) {
      // Already recorded on the connection and its run; carry on with the rest.
      summary.failed++;
      console.error(
        JSON.stringify({
          level: "error",
          msg: "bank_feed_scheduled_sync_failed",
          connectionId: connection.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  return summary;
}
