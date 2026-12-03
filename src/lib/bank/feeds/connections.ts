import "server-only";
import { and, eq, isNull, max } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankConnections, bankTransactions } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { open, seal } from "@/lib/crypto/secret-box";
import { resolveBankDisplayName, type BankProviderId } from "@/lib/bank/providers";
import { BankFeedError, type BankFeedProvider, type CompletedConnection, type ConnectionDetails, type FeedAccount } from "@/lib/bank/feeds/types";

export class BankConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BankConnectionError";
  }
}

type BankConnection = typeof bankConnections.$inferSelect;
type BankAccount = typeof bankAccounts.$inferSelect;

/** A connection of this company, or null. Never returns another company's. */
export async function getBankConnection(companyId: string, connectionId: string): Promise<BankConnection | null> {
  const [row] = await getDb()
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.id, connectionId), eq(bankConnections.companyId, companyId)))
    .limit(1);
  return row ?? null;
}

/**
 * Store a connection once the person has given consent, sealing its
 * credentials. Connecting the same bank login again (same provider id)
 * replaces the credentials on the existing row, but only within the company
 * that made it.
 */
export async function saveBankConnection(input: {
  companyId: string;
  userId: string | null;
  provider: BankFeedProvider["id"];
  completed: CompletedConnection;
  details: ConnectionDetails;
}): Promise<BankConnection> {
  const db = getDb();
  const values = {
    institutionId: input.details.institutionId,
    institutionName: input.details.institutionName,
    consentExpiresAt: input.details.consentExpiresAt,
    credentialsSealed: seal(input.completed.credentials),
    status: "active" as const,
    lastErrorCode: null,
    lastErrorMessage: null,
    revokedAt: null,
    revokedByUserId: null,
  };
  const [row] = await db
    .insert(bankConnections)
    .values({
      companyId: input.companyId,
      provider: input.provider,
      externalId: input.completed.externalId,
      createdByUserId: input.userId,
      ...values,
    })
    .onConflictDoUpdate({
      target: [bankConnections.provider, bankConnections.externalId],
      set: values,
      setWhere: eq(bankConnections.companyId, input.companyId),
    })
    .returning();
  if (!row) throw new BankConnectionError("This bank connection belongs to another company");

  await writeAudit({
    companyId: input.companyId,
    actorUserId: input.userId,
    action: "bank.feed_connect",
    entityType: "bank_connection",
    entityId: row.id,
    meta: { provider: input.provider, institutionId: row.institutionId, accounts: input.details.accounts.length },
  });
  return row;
}

function nextDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Where a feed should start for an account that may already have CSV rows:
 * the day after the latest one, so the two sources don't overlap. Null when
 * the account has no transactions, so the feed brings everything it can.
 */
export async function defaultFeedStartDate(companyId: string, bankAccountId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ latest: max(bankTransactions.bookedAt) })
    .from(bankTransactions)
    .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
    .where(and(eq(bankTransactions.bankAccountId, bankAccountId), eq(bankAccounts.companyId, companyId)));
  return row?.latest ? nextDay(row.latest) : null;
}

/**
 * Link one account at the bank to an Alfa bank account: an existing one
 * (keeping its CSV history, with the feed starting after it) or a new one.
 */
export async function linkFeedAccount(input: {
  companyId: string;
  connectionId: string;
  account: FeedAccount;
  target: { bankAccountId: string } | { create: { provider: BankProviderId; name?: string | null } };
  /** Overrides the default start; null imports everything the feed has. */
  feedStartDate?: string | null;
  actorUserId: string | null;
}): Promise<BankAccount> {
  const db = getDb();
  const connection = await getBankConnection(input.companyId, input.connectionId);
  if (!connection || connection.revokedAt) throw new BankConnectionError("Bank connection not found");

  const feedFields = {
    source: "feed" as const,
    connectionId: connection.id,
    externalAccountId: input.account.externalAccountId,
    accountMask: input.account.mask,
  };

  let linked: BankAccount | undefined;
  if ("bankAccountId" in input.target) {
    const [existing] = await db
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.id, input.target.bankAccountId), eq(bankAccounts.companyId, input.companyId)))
      .limit(1);
    if (!existing) throw new BankConnectionError("Bank account not found");
    if (
      existing.connectionId &&
      (existing.connectionId !== connection.id || existing.externalAccountId !== input.account.externalAccountId)
    ) {
      throw new BankConnectionError("That bank account is already linked to another feed");
    }
    const feedStartDate =
      input.feedStartDate !== undefined
        ? input.feedStartDate
        : await defaultFeedStartDate(input.companyId, existing.id);
    [linked] = await db
      .update(bankAccounts)
      .set({ ...feedFields, feedStartDate })
      .where(and(eq(bankAccounts.id, existing.id), eq(bankAccounts.companyId, input.companyId)))
      .returning();
  } else {
    const { provider, name } = input.target.create;
    [linked] = await db
      .insert(bankAccounts)
      .values({
        companyId: input.companyId,
        provider,
        name: name?.trim() || input.account.name || resolveBankDisplayName(provider),
        feedStartDate: input.feedStartDate ?? null,
        ...feedFields,
      })
      .returning();
  }
  if (!linked) throw new BankConnectionError("Bank account not found");

  // Start the feed again from the beginning, so the next sync brings this
  // account's history even if earlier syncs passed it by while it was
  // unlinked. Rows already imported are skipped by dedupe.
  await db
    .update(bankConnections)
    .set({ syncCursor: null })
    .where(and(eq(bankConnections.id, connection.id), eq(bankConnections.companyId, input.companyId)));

  await writeAudit({
    companyId: input.companyId,
    actorUserId: input.actorUserId,
    action: "bank.feed_link_account",
    entityType: "bank_account",
    entityId: linked.id,
    meta: { connectionId: connection.id, feedStartDate: linked.feedStartDate },
  });
  return linked;
}

/**
 * Disconnect a feed: withdraw consent at the provider, drop the credentials
 * and turn its accounts back into CSV accounts. Imported transactions stay.
 */
export async function revokeBankConnection(input: {
  companyId: string;
  connectionId: string;
  actorUserId: string | null;
  provider: BankFeedProvider;
}): Promise<void> {
  const db = getDb();
  const connection = await getBankConnection(input.companyId, input.connectionId);
  if (!connection) throw new BankConnectionError("Bank connection not found");
  if (connection.revokedAt || !connection.credentialsSealed) return;

  try {
    await input.provider.disconnect(open(connection.credentialsSealed));
  } catch (err) {
    // Already gone at the provider is fine; anything else is worth knowing
    // about, but the person asked to disconnect, so Alfa stops either way.
    if (!(err instanceof BankFeedError && err.kind === "gone")) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "bank_feed_disconnect_failed",
          connectionId: connection.id,
          code: err instanceof BankFeedError ? err.code : null,
        }),
      );
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(bankConnections)
      .set({ status: "revoked", credentialsSealed: null, revokedAt: new Date(), revokedByUserId: input.actorUserId })
      .where(
        and(
          eq(bankConnections.id, connection.id),
          eq(bankConnections.companyId, input.companyId),
          isNull(bankConnections.revokedAt),
        ),
      );
    await tx
      .update(bankAccounts)
      .set({ source: "csv", connectionId: null })
      .where(and(eq(bankAccounts.connectionId, connection.id), eq(bankAccounts.companyId, input.companyId)));
  });

  await writeAudit({
    companyId: input.companyId,
    actorUserId: input.actorUserId,
    action: "bank.feed_disconnect",
    entityType: "bank_connection",
    entityId: connection.id,
  });
}

/**
 * Withdraw every live connection at the provider before a company's data is
 * deleted (company deletion, demo resets), so no consent outlives the
 * company. Best effort: a failure is logged and never blocks the deletion.
 */
export async function revokeAllBankConnections(companyId: string, provider?: BankFeedProvider): Promise<number> {
  const live = await getDb()
    .select({ id: bankConnections.id })
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, companyId), isNull(bankConnections.revokedAt)));
  if (live.length === 0) return 0;

  let revoked = 0;
  try {
    const { bankFeedProvider } = await import("@/lib/bank/feeds/config");
    const client = provider ?? bankFeedProvider();
    for (const { id } of live) {
      await revokeBankConnection({ companyId, connectionId: id, actorUserId: null, provider: client });
      revoked++;
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "bank_feed_revoke_all_failed",
        companyId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
  return revoked;
}
