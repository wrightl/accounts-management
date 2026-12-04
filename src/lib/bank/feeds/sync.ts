import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankConnections, bankSyncRuns } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { needsReseal, open, seal } from "@/lib/crypto/secret-box";
import { ingestBankRows, type IngestBatch } from "@/lib/bank/ingest";
import { getBankConnection } from "@/lib/bank/feeds/connections";
import { applyFeedChanges, flagWithdrawn } from "@/lib/bank/feeds/changes";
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
  /** Rows the bank changed, updated to match. */
  updated: number;
  /** Rows the bank changed that were reconciled or locked, flagged for review. */
  changedForReview: number;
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
  added: FeedTransaction[];
  /** Changed since they were sent, in the order the bank sent the changes. */
  modified: FeedTransaction[];
  /** Provider ids of transactions the bank withdrew. */
  removedIds: string[];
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
      const added: FeedTransaction[] = [];
      const modified: FeedTransaction[] = [];
      const removedIds: string[] = [];
      let cursor = startCursor;
      for (;;) {
        const page = await provider.syncTransactions(credentials, cursor);
        added.push(...page.added);
        modified.push(...page.modified);
        removedIds.push(...page.removedIds);
        cursor = page.nextCursor;
        if (!page.hasMore) break;
      }
      return { added, modified, removedIds, cursor: cursor ?? "" };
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
 * nobody has linked are counted, not imported. Transactions the bank changed
 * are updated unless reconciled or locked, then flagged instead (see
 * applyFeedChanges). Withdrawn transactions are kept and flagged for review,
 * since they may already be reconciled. With no accounts linked yet, nothing
 * is fetched.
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
    const accounts = await db
      .select({ id: bankAccounts.id, externalAccountId: bankAccounts.externalAccountId, feedStartDate: bankAccounts.feedStartDate })
      .from(bankAccounts)
      .where(and(eq(bankAccounts.connectionId, connection.id), eq(bankAccounts.companyId, companyId)));
    if (accounts.length === 0) {
      // Nothing linked yet, for example while someone is still choosing
      // accounts. Fetching now would move the cursor past history nobody
      // could import, so leave everything for the first sync after linking.
      const none: SyncCounts = {
        fetched: 0,
        inserted: 0,
        skipped: 0,
        skippedNonGbp: 0,
        skippedBeforeStart: 0,
        skippedUnlinked: 0,
        removed: 0,
        updated: 0,
        changedForReview: 0,
      };
      await db.update(bankSyncRuns).set({ finishedAt: new Date() }).where(runWhere);
      return { ok: true, runId, ...none, possibleDuplicates: 0 };
    }
    const byExternalId = new Map(accounts.map((a) => [a.externalAccountId, a]));

    const credentials = open(connection.credentialsSealed);
    const collected = await collectChanges(input.provider, credentials, connection.syncCursor);

    const counts: SyncCounts = {
      fetched: 0,
      inserted: 0,
      skipped: 0,
      skippedNonGbp: 0,
      skippedBeforeStart: 0,
      skippedUnlinked: 0,
      removed: collected.removedIds.length,
      updated: 0,
      changedForReview: 0,
    };
    /** Rows to import, and rows the bank changed, by Alfa bank account. */
    const batches = new Map<string, IngestBatch>();
    const changes = new Map<string, IngestBatch>();
    const sort = (tx: FeedTransaction, into: Map<string, IngestBatch>) => {
      if (tx.pending) return;
      counts.fetched++;
      const account = byExternalId.get(tx.externalAccountId);
      if (!account) {
        counts.skippedUnlinked++;
        return;
      }
      if (account.feedStartDate && tx.row.bookedAt < account.feedStartDate) {
        counts.skippedBeforeStart++;
        return;
      }
      const batch = into.get(account.id) ?? { accountId: account.id, rows: [] };
      batch.rows.push(tx.row);
      into.set(account.id, batch);
    };
    for (const tx of collected.added) sort(tx, batches);
    for (const tx of collected.modified) sort(tx, changes);

    // Changes first, so a row sent as new and then changed in the same sync
    // is imported once, as changed.
    for (const change of changes.values()) {
      const applied = await applyFeedChanges(companyId, change.accountId, change.rows);
      counts.updated += applied.updated;
      counts.changedForReview += applied.changedForReview;
      counts.skipped += applied.unchanged;
      if (applied.missing.length === 0) continue;
      const batch = batches.get(change.accountId) ?? { accountId: change.accountId, rows: [] };
      // The changed version replaces any earlier copy of the same row in this sync.
      const missingIds = new Set(applied.missing.map((r) => r.externalId));
      batch.rows = [...batch.rows.filter((r) => !missingIds.has(r.externalId)), ...applied.missing];
      batches.set(change.accountId, batch);
    }

    counts.changedForReview += await flagWithdrawn(
      companyId,
      accounts.map((a) => a.id),
      collected.removedIds,
    );

    const ingested = await ingestBankRows(companyId, [...batches.values()]);
    counts.inserted = ingested.inserted;
    counts.skipped += ingested.skipped;
    counts.skippedNonGbp = ingested.skippedNonGbp;
    let possibleDuplicates = 0;
    for (const account of ingested.accounts) {
      possibleDuplicates += await flagPossibleDuplicates(companyId, account.accountId, account.insertedIds);
    }

    // The cursor moves only once every row is in, so a failure above means
    // the next sync fetches the same changes again (dedupe makes that safe).
    // It also moves only if nobody reset it meanwhile: linking an account
    // starts the feed again from the beginning, and that must win.
    await db
      .update(bankConnections)
      .set({ syncCursor: collected.cursor })
      .where(
        and(
          connectionWhere,
          connection.syncCursor === null
            ? isNull(bankConnections.syncCursor)
            : eq(bankConnections.syncCursor, connection.syncCursor),
        ),
      );
    await db
      .update(bankConnections)
      .set({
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
      meta: {
        trigger: input.trigger,
        ...counts,
        possibleDuplicates,
        categorisedByRules: ingested.categorisedByRules,
        suggested: ingested.suggestions.length,
      },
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
