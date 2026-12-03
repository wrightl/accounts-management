import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankConnections, bankSyncRuns } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { appBaseUrl } from "@/lib/billing/stripe";
import { getEntitlements } from "@/lib/billing/entitlements";
import { open } from "@/lib/crypto/secret-box";
import { parseProviderFromLegacyName } from "@/lib/bank/providers";
import { bankFeedProvider, bankFeedsEnabled } from "@/lib/bank/feeds/config";
import { bankFeedsWebhookUrl } from "@/lib/bank/feeds/webhook";
import { syncBankConnection } from "@/lib/bank/feeds/sync";
import { hitRateLimit } from "@/lib/rate-limit";
import {
  BankConnectionError,
  defaultFeedStartDate,
  getBankConnection,
  linkFeedAccount,
  saveBankConnection,
} from "@/lib/bank/feeds/connections";
import type { BankFeedProvider, FeedAccount } from "@/lib/bank/feeds/types";

/** Where UK banks send people back to after their own sign-in, mid-way through Plaid Link. */
export const BANK_FEEDS_OAUTH_PATH = "/settings/bank-feeds/oauth";

export function bankFeedsRedirectUri(): string {
  return `${appBaseUrl()}${BANK_FEEDS_OAUTH_PATH}`;
}

export type BankFeedsAccess = "available" | "not_enabled" | "not_entitled";

/** Whether this company can use bank feeds: switched on here, and on a plan that includes them. */
export async function bankFeedsAccess(companyId: string): Promise<BankFeedsAccess> {
  if (!bankFeedsEnabled()) return "not_enabled";
  const entitlements = await getEntitlements(companyId);
  return entitlements.liveBankFeed ? "available" : "not_entitled";
}

async function requireAccess(companyId: string): Promise<void> {
  const access = await bankFeedsAccess(companyId);
  if (access === "not_enabled") throw new BankConnectionError("Bank feeds aren't available on this server yet.");
  if (access === "not_entitled") throw new BankConnectionError("Bank feeds aren't included in your plan.");
}

async function liveConnection(companyId: string, connectionId: string) {
  const connection = await getBankConnection(companyId, connectionId);
  if (!connection || connection.revokedAt || !connection.credentialsSealed) {
    throw new BankConnectionError("Bank connection not found");
  }
  return { connection, credentials: open(connection.credentialsSealed) };
}

/**
 * A token for the browser to open Plaid Link with: a new connection, or, with
 * `connectionId`, the same login again to reconfirm consent or sign in again.
 */
export async function startBankFeedLink(input: {
  companyId: string;
  userId: string;
  connectionId?: string;
  provider?: BankFeedProvider;
}): Promise<{ linkToken: string; expiresAt: string }> {
  await requireAccess(input.companyId);
  const provider = input.provider ?? bankFeedProvider();
  const credentials = input.connectionId
    ? (await liveConnection(input.companyId, input.connectionId)).credentials
    : undefined;
  const started = await provider.startConnection({
    clientUserId: input.userId,
    redirectUri: bankFeedsRedirectUri(),
    webhookUrl: bankFeedsWebhookUrl(input.companyId),
    credentials,
  });
  return { linkToken: started.linkToken, expiresAt: started.expiresAt };
}

/** Store a new connection once Plaid Link hands back a public token. */
export async function completeBankFeedLink(input: {
  companyId: string;
  userId: string;
  publicToken: string;
  provider?: BankFeedProvider;
}): Promise<{ connectionId: string }> {
  await requireAccess(input.companyId);
  const provider = input.provider ?? bankFeedProvider();
  const completed = await provider.completeConnection(input.publicToken);
  const details = await provider.getConnection(completed.credentials);
  const connection = await saveBankConnection({
    companyId: input.companyId,
    userId: input.userId,
    provider: provider.id,
    completed,
    details,
  });
  return { connectionId: connection.id };
}

/**
 * After someone signs in again or reconfirms consent in Plaid Link's update
 * mode: read the new consent expiry and let syncs run again.
 */
export async function reconfirmBankConnection(input: {
  companyId: string;
  userId: string;
  connectionId: string;
  provider?: BankFeedProvider;
}): Promise<void> {
  await requireAccess(input.companyId);
  const provider = input.provider ?? bankFeedProvider();
  const { connection, credentials } = await liveConnection(input.companyId, input.connectionId);
  const details = await provider.getConnection(credentials);
  await getDb()
    .update(bankConnections)
    .set({ consentExpiresAt: details.consentExpiresAt, status: "active", lastErrorCode: null, lastErrorMessage: null })
    .where(and(eq(bankConnections.id, connection.id), eq(bankConnections.companyId, input.companyId)));
  await writeAudit({
    companyId: input.companyId,
    actorUserId: input.userId,
    action: "bank.feed_reconfirm",
    entityType: "bank_connection",
    entityId: connection.id,
    meta: { consentExpiresAt: details.consentExpiresAt?.toISOString() ?? null },
  });
}

export interface LinkableAccount extends FeedAccount {
  /** The Alfa bank account it's linked to now, if any. */
  linkedBankAccountId: string | null;
}

export interface AlfaAccountOption {
  id: string;
  name: string;
  provider: string;
  /** Linked to another account at a bank already, so it can't take this one. */
  linkedElsewhere: boolean;
  /** Where the feed would start if linked: the day after its last transaction. */
  defaultFeedStartDate: string | null;
}

/** What the linking screen needs: the accounts at the bank, and the company's Alfa bank accounts. */
export async function getLinkableAccounts(input: {
  companyId: string;
  connectionId: string;
  provider?: BankFeedProvider;
}): Promise<{
  institutionName: string | null;
  feedAccounts: LinkableAccount[];
  alfaAccounts: AlfaAccountOption[];
}> {
  await requireAccess(input.companyId);
  const provider = input.provider ?? bankFeedProvider();
  const { connection, credentials } = await liveConnection(input.companyId, input.connectionId);
  const details = await provider.getConnection(credentials);

  const accounts = await getDb()
    .select({
      id: bankAccounts.id,
      name: bankAccounts.name,
      provider: bankAccounts.provider,
      connectionId: bankAccounts.connectionId,
      externalAccountId: bankAccounts.externalAccountId,
    })
    .from(bankAccounts)
    .where(eq(bankAccounts.companyId, input.companyId))
    .orderBy(bankAccounts.createdAt);

  const linkedTo = new Map(
    accounts
      .filter((a) => a.connectionId === connection.id && a.externalAccountId)
      .map((a) => [a.externalAccountId!, a.id]),
  );
  const alfaAccounts: AlfaAccountOption[] = [];
  for (const a of accounts) {
    alfaAccounts.push({
      id: a.id,
      name: a.name,
      provider: a.provider,
      linkedElsewhere: a.connectionId !== null && a.connectionId !== connection.id,
      defaultFeedStartDate: await defaultFeedStartDate(input.companyId, a.id),
    });
  }

  return {
    institutionName: connection.institutionName ?? details.institutionName,
    feedAccounts: details.accounts.map((a) => ({ ...a, linkedBankAccountId: linkedTo.get(a.externalAccountId) ?? null })),
    alfaAccounts,
  };
}

export type LinkChoice = {
  externalAccountId: string;
  target: "skip" | "new" | { bankAccountId: string };
  /** yyyy-mm-dd, or null to import all the history the bank gives. Omitted uses the default. */
  feedStartDate?: string | null;
};

/**
 * Link the accounts the person chose. Account ids are checked against what
 * the provider says is behind this connection, so only real accounts at this
 * bank can be linked. Returns how many were linked.
 */
export async function linkBankFeedAccounts(input: {
  companyId: string;
  userId: string;
  connectionId: string;
  choices: LinkChoice[];
  provider?: BankFeedProvider;
}): Promise<{ linked: number }> {
  await requireAccess(input.companyId);
  const provider = input.provider ?? bankFeedProvider();
  const { connection, credentials } = await liveConnection(input.companyId, input.connectionId);
  const details = await provider.getConnection(credentials);
  const byId = new Map(details.accounts.map((a) => [a.externalAccountId, a]));

  const chosenTargets = input.choices
    .map((c) => (typeof c.target === "object" ? c.target.bankAccountId : null))
    .filter((id): id is string => id !== null);
  if (new Set(chosenTargets).size !== chosenTargets.length) {
    throw new BankConnectionError("Each Alfa bank account can only take one account at the bank");
  }

  const bankProvider = parseProviderFromLegacyName(connection.institutionName);
  let linked = 0;
  for (const choice of input.choices) {
    if (choice.target === "skip") continue;
    const account = byId.get(choice.externalAccountId);
    if (!account) throw new BankConnectionError("That account isn't part of this bank connection");
    await linkFeedAccount({
      companyId: input.companyId,
      connectionId: connection.id,
      account,
      target:
        choice.target === "new"
          ? { create: { provider: bankProvider, name: account.mask ? `${account.name} (${account.mask})` : account.name } }
          : choice.target,
      feedStartDate: choice.feedStartDate,
      actorUserId: input.userId,
    });
    linked++;
  }
  return { linked };
}

export interface ConnectionSummary {
  id: string;
  institutionName: string | null;
  status: (typeof bankConnections.$inferSelect)["status"];
  consentExpiresAt: Date | null;
  lastSyncedAt: Date | null;
  lastErrorMessage: string | null;
  lastErrorCode: string | null;
  createdAt: Date;
  accounts: { id: string; name: string; mask: string | null; feedStartDate: string | null }[];
  latestRun: {
    trigger: (typeof bankSyncRuns.$inferSelect)["trigger"];
    startedAt: Date;
    finishedAt: Date | null;
    inserted: number;
    errorMessage: string | null;
  } | null;
}

/** The company's live connections, with their linked accounts and latest sync. */
export async function listBankConnections(companyId: string): Promise<ConnectionSummary[]> {
  const db = getDb();
  const connections = await db
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, companyId), isNull(bankConnections.revokedAt)))
    .orderBy(bankConnections.createdAt);
  if (connections.length === 0) return [];
  const ids = connections.map((c) => c.id);

  const [accounts, runs] = await Promise.all([
    db
      .select({
        id: bankAccounts.id,
        name: bankAccounts.name,
        mask: bankAccounts.accountMask,
        feedStartDate: bankAccounts.feedStartDate,
        connectionId: bankAccounts.connectionId,
      })
      .from(bankAccounts)
      .where(and(eq(bankAccounts.companyId, companyId), inArray(bankAccounts.connectionId, ids)))
      .orderBy(bankAccounts.createdAt),
    db
      .selectDistinctOn([bankSyncRuns.connectionId])
      .from(bankSyncRuns)
      .where(and(eq(bankSyncRuns.companyId, companyId), inArray(bankSyncRuns.connectionId, ids)))
      .orderBy(bankSyncRuns.connectionId, desc(bankSyncRuns.startedAt)),
  ]);

  return connections.map((c) => {
    const run = runs.find((r) => r.connectionId === c.id);
    return {
      id: c.id,
      institutionName: c.institutionName,
      status: c.status,
      consentExpiresAt: c.consentExpiresAt,
      lastSyncedAt: c.lastSyncedAt,
      lastErrorMessage: c.lastErrorMessage,
      lastErrorCode: c.lastErrorCode,
      createdAt: c.createdAt,
      accounts: accounts.filter((a) => a.connectionId === c.id),
      latestRun: run
        ? {
            trigger: run.trigger,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            inserted: run.inserted,
            errorMessage: run.errorMessage,
          }
        : null,
    };
  });
}

/** Whether a sync of the connection is running now (or was cut off without finishing). */
export function syncInProgress(run: ConnectionSummary["latestRun"], now = new Date()): boolean {
  // A run that hasn't finished after 15 minutes was cut off; don't spin forever.
  return Boolean(run && !run.finishedAt && now.getTime() - run.startedAt.getTime() < 15 * 60_000);
}

/** For the Transactions page: a short line on the company's feeds, or null when it has none. */
export async function bankFeedsStatusLine(
  companyId: string,
): Promise<{ connected: number; needsAttention: boolean; lastSyncedAt: Date | null } | null> {
  const rows = await getDb()
    .select({ status: bankConnections.status, lastSyncedAt: bankConnections.lastSyncedAt })
    .from(bankConnections)
    .where(
      and(eq(bankConnections.companyId, companyId), isNull(bankConnections.revokedAt)),
    );
  if (rows.length === 0) return null;
  const synced = rows.map((r) => r.lastSyncedAt).filter((d): d is Date => d !== null);
  return {
    connected: rows.length,
    needsAttention: rows.some((r) => r.status !== "active"),
    lastSyncedAt: synced.length ? new Date(Math.min(...synced.map((d) => d.getTime()))) : null,
  };
}

/** Manual syncs allowed per connection per hour. Plaid refreshes from the bank a few times a day anyway. */
export const SYNC_NOW_LIMIT = { limit: 4, windowSeconds: 60 * 60 };

/**
 * Fetch what Plaid has now for one connection, when someone asks. Limited
 * per connection, and refused while the bank is waiting for them to sign in
 * again, since the sync would only fail.
 */
export async function syncBankFeedNow(input: {
  companyId: string;
  userId: string;
  connectionId: string;
  provider?: BankFeedProvider;
}): Promise<{ inserted: number; possibleDuplicates: number; changedForReview: number }> {
  await requireAccess(input.companyId);
  const { connection } = await liveConnection(input.companyId, input.connectionId);
  if (connection.status === "reauth_required") {
    throw new BankConnectionError("Sign in to your bank again before syncing.");
  }
  const limited = await hitRateLimit(`bank-feed-sync-now:${connection.id}`, SYNC_NOW_LIMIT);
  if (!limited.allowed) {
    const minutes = Math.ceil(limited.retryAfterSeconds / 60);
    throw new BankConnectionError(`You've synced this bank a few times already. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`);
  }
  const result = await syncBankConnection({
    companyId: input.companyId,
    connectionId: connection.id,
    trigger: "manual",
    provider: input.provider ?? bankFeedProvider(),
    actorUserId: input.userId,
  });
  if (!result.ok) {
    throw new BankConnectionError(
      result.reason === "reauth"
        ? "Your bank needs you to sign in again."
        : result.reason === "retry"
          ? "Your bank or Plaid didn't answer. Try again in a few minutes."
          : "Alfa couldn't update from your bank. Contact support if this keeps happening.",
    );
  }
  return { inserted: result.inserted, possibleDuplicates: result.possibleDuplicates, changedForReview: result.changedForReview };
}

/** "Sync now" on Transactions: every connection that can sync, each within its own limit. */
export async function syncCompanyBankFeedsNow(input: {
  companyId: string;
  userId: string;
  provider?: BankFeedProvider;
}): Promise<{ inserted: number; possibleDuplicates: number; changedForReview: number; errors: string[] }> {
  await requireAccess(input.companyId);
  const live = await getDb()
    .select({ id: bankConnections.id })
    .from(bankConnections)
    .where(
      and(
        eq(bankConnections.companyId, input.companyId),
        isNull(bankConnections.revokedAt),
        inArray(bankConnections.status, ["active", "error"]),
      ),
    );
  const total = { inserted: 0, possibleDuplicates: 0, changedForReview: 0, errors: [] as string[] };
  for (const { id } of live) {
    try {
      const result = await syncBankFeedNow({ ...input, connectionId: id });
      total.inserted += result.inserted;
      total.possibleDuplicates += result.possibleDuplicates;
      total.changedForReview += result.changedForReview;
    } catch (err) {
      if (!(err instanceof BankConnectionError)) throw err;
      total.errors.push(err.message);
    }
  }
  return total;
}
