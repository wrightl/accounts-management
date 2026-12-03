import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankConnections, bankSyncRuns } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { needsReseal, open, seal } from "@/lib/crypto/secret-box";
import { ingestBankRows, type IngestBatch } from "@/lib/bank/ingest";
import { getBankConnection } from "@/lib/bank/feeds/connections";
import { flagPossibleDuplicates } from "@/lib/bank/feeds/duplicates";
import { notifyBankFeedAttention } from "@/lib/bank/feeds/notify";
import { logPlatformEvent } from "@/lib/platform-log";
import { BankFeedError, type BankFeedProvider, type FeedTransaction } from "@/lib/bank/feeds/types";

type SyncTrigger = (typeof bankSyncRuns.$inferInsert)["trigger"];

/** Times to start a sync again when the bank's data changes mid-way through. */
const MAX_RESTARTS = 3;

/** Temporary failures in a row before a connection counts as broken. */
export const FAILURES_BEFORE_ERROR = 5;

const HOUR_MS = 60 * 60 * 1000;

/** How long scheduled syncs wait after `failures` failures in a row: 1, 2, 4, 8 hours, then a day. */
export function backoffAfter(failures: number, now: Date = new Date()): Date {
  const hours = Math.min(24, 2 ** Math.max(0, failures - 1));
  return new Date(now.getTime() + hours * HOUR_MS);
}

export interface SyncCounts {
  fetched: number;
  inserted: number;
  skipped: number;
  skippedNonGbp: number;
  skippedBeforeStart: number;
  skippedUnlinked: number;
  removed: number;
}

export type SyncResult =
  | ({
      ok: true;
      runId: string;
      /** New rows that look like a CSV row already on the account. */
      possibleDuplicates: number;
    } & SyncCounts)
  | { ok: false; runId: string | null; reason: "revoked" | "reauth" | "retry" | "gone" | "fatal"; message: string };

interface Collected {
  transactions: FeedTransaction[];
  removed: number;
  cursor: string;
}

/**
 * Page through every change since `cursor`. Nothing is kept until the last
 * page is in: if the bank's data changes mid-way, start again from the
 * original cursor, as Plaid requires.
 */
async function collectChanges(
  provider: BankFeedProvider,
  credentials: string,
  startCursor: string | null,
): Promise<Collected> {
  for (let attempt = 0; ; attempt++) {
    try {
      const transactions: FeedTransaction[] = [];
      let removed = 0;
      let cursor = startCursor;
      for (;;) {
        const page = await provider.syncTransactions(credentials, cursor);
        transactions.push(...page.added, ...page.modified);
        removed += page.removedIds.length;
        cursor = page.nextCursor;
        if (!page.hasMore) break;
      }
      return { transactions, removed, cursor: cursor ?? "" };
    } catch (err) {
      if (err instanceof BankFeedError && err.kind === "restart" && attempt < MAX_RESTARTS) continue;
      throw err;
    }
  }
}

/**
 * Bring a connection's linked accounts up to date. Booked transactions are
 * imported through the same ingest as CSV uploads; pending ones wait until
 * they book. Rows before an account's feedStartDate and rows for accounts
 * nobody has linked are counted, not imported. Withdrawn transactions are
 * counted too but kept, since they may already be reconciled.
 *
 * Provider failures are recorded on the connection and the run and returned,
 * not thrown, so one bad connection doesn't stop a batch of syncs.
 */
export async function syncBankConnection(input: {
  companyId: string;
  connectionId: string;
  trigger: SyncTrigger;
  provider: BankFeedProvider;
  actorUserId?: string | null;
}): Promise<SyncResult> {
  const db = getDb();
  const { companyId } = input;
  const connection = await getBankConnection(companyId, input.connectionId);
  if (!connection) throw new Error("Bank connection not found for company");
  if (connection.revokedAt || !connection.credentialsSealed) {
    return { ok: false, runId: null, reason: "revoked", message: "This bank connection has been disconnected" };
  }

  const [run] = await db
    .insert(bankSyncRuns)
    .values({ companyId, connectionId: connection.id, trigger: input.trigger })
    .returning({ id: bankSyncRuns.id });
  const runId = run!.id;
  const connectionWhere = and(eq(bankConnections.id, connection.id), eq(bankConnections.companyId, companyId));
  const runWhere = and(eq(bankSyncRuns.id, runId), eq(bankSyncRuns.companyId, companyId));

  try {
    const credentials = open(connection.credentialsSealed);
    const collected = await collectChanges(input.provider, credentials, connection.syncCursor);

    const accounts = await db
      .select({ id: bankAccounts.id, externalAccountId: bankAccounts.externalAccountId, feedStartDate: bankAccounts.feedStartDate })
      .from(bankAccounts)
      .where(and(eq(bankAccounts.connectionId, connection.id), eq(bankAccounts.companyId, companyId)));
    const byExternalId = new Map(accounts.map((a) => [a.externalAccountId, a]));

    const counts: SyncCounts = {
      fetched: 0,
      inserted: 0,
      skipped: 0,
      skippedNonGbp: 0,
      skippedBeforeStart: 0,
      skippedUnlinked: 0,
      removed: collected.removed,
    };
    const batches = new Map<string, IngestBatch>();
    for (const tx of collected.transactions) {
      if (tx.pending) continue;
      counts.fetched++;
      const account = byExternalId.get(tx.externalAccountId);
      if (!account) {
        counts.skippedUnlinked++;
        continue;
      }
      if (account.feedStartDate && tx.row.bookedAt < account.feedStartDate) {
        counts.skippedBeforeStart++;
        continue;
      }
      const batch = batches.get(account.id) ?? { accountId: account.id, rows: [] };
      batch.rows.push(tx.row);
      batches.set(account.id, batch);
    }

    const ingested = await ingestBankRows(companyId, [...batches.values()]);
    counts.inserted = ingested.inserted;
    counts.skipped = ingested.skipped;
    counts.skippedNonGbp = ingested.skippedNonGbp;
    let possibleDuplicates = 0;
    for (const account of ingested.accounts) {
      possibleDuplicates += await flagPossibleDuplicates(companyId, account.accountId, account.insertedIds);
    }

    // The cursor moves only once every row is in, so a failure above means
    // the next sync fetches the same changes again (dedupe makes that safe).
    await db
      .update(bankConnections)
      .set({
        syncCursor: collected.cursor,
        lastSyncedAt: new Date(),
        status: "active",
        lastErrorCode: null,
        lastErrorMessage: null,
        consecutiveFailures: 0,
        nextSyncAfter: null,
        ...(needsReseal(connection.credentialsSealed) ? { credentialsSealed: seal(credentials) } : {}),
      })
      .where(connectionWhere);
    await db.update(bankSyncRuns).set({ ...counts, possibleDuplicates, finishedAt: new Date() }).where(runWhere);

    await writeAudit({
      companyId,
      actorUserId: input.actorUserId ?? null,
      action: "bank.feed_sync",
      entityType: "bank_connection",
      entityId: connection.id,
      meta: { trigger: input.trigger, ...counts, possibleDuplicates, suggested: ingested.suggestions.length },
    });
    return { ok: true, runId, ...counts, possibleDuplicates };
  } catch (err) {
    const feedError = err instanceof BankFeedError ? err : null;
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(bankSyncRuns)
      .set({ finishedAt: new Date(), errorCode: feedError?.code ?? null, errorMessage: message })
      .where(runWhere);

    const kind = !feedError ? "fatal" : feedError.kind === "restart" ? "retry" : feedError.kind;
    const failures = connection.consecutiveFailures + 1;
    // Signing in again is the person's job, so it doesn't count towards "broken";
    // temporary failures do once they've gone on long enough.
    const status =
      kind === "reauth"
        ? "reauth_required"
        : kind === "retry" && failures < FAILURES_BEFORE_ERROR
          ? connection.status
          : "error";
    await db
      .update(bankConnections)
      .set({
        status,
        lastErrorCode: feedError?.code ?? null,
        lastErrorMessage: message,
        consecutiveFailures: kind === "reauth" ? connection.consecutiveFailures : failures,
        nextSyncAfter: kind === "reauth" ? null : backoffAfter(failures),
      })
      .where(connectionWhere);

    if (status !== connection.status) {
      await reportStatusChange({ companyId, connectionId: connection.id, institutionName: connection.institutionName, status, code: feedError?.code ?? null, message });
    }

    if (!feedError) throw err;
    return { ok: false, runId, reason: kind, message };
  }
}

/** Tell people (and Alfa's platform admins, for errors) when a feed stops working. */
async function reportStatusChange(input: {
  companyId: string;
  connectionId: string;
  institutionName: string | null;
  status: "active" | "reauth_required" | "error" | "revoked";
  code: string | null;
  message: string;
}): Promise<void> {
  if (input.status === "error") {
    await logPlatformEvent({
      level: "error",
      source: "bank_feed_sync",
      message: `Bank feed stopped: ${input.message}`,
      companyId: input.companyId,
      meta: { connectionId: input.connectionId, code: input.code, institution: input.institutionName },
    });
  }
  if (input.status === "reauth_required" || input.status === "error") {
    await notifyBankFeedAttention({
      companyId: input.companyId,
      connectionId: input.connectionId,
      institutionName: input.institutionName,
      reason: input.status === "error" ? "error" : "reauth",
    });
  }
}
