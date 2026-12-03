import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, bankAccounts, bankConnections, bankSyncRuns, bankTransactions, companies, reconciliationMatches, users } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";
import {
  BankFeedError,
  type BankFeedProvider,
  type ConnectionDetails,
  type FeedSyncPage,
  type FeedTransaction,
} from "@/lib/bank/feeds/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@/lib/notifications/push", () => ({ sendPushToUser: vi.fn(async () => undefined) }));

const KEY = Buffer.alloc(32, 9).toString("base64");
let savedKey: string | undefined;

const { saveBankConnection, linkFeedAccount, revokeBankConnection, getBankConnection, defaultFeedStartDate, BankConnectionError } =
  await import("@/lib/bank/feeds/connections");
const { syncBankConnection } = await import("@/lib/bank/feeds/sync");
const { ingestBankRows } = await import("@/lib/bank/ingest");
const { acceptBankRevision, keepAlfaVersion } = await import("@/lib/bank/feeds/changes");

function tx(id: string, account: string, bookedAt: string, amountPence: number, extra: Partial<FeedTransaction> = {}): FeedTransaction {
  return {
    externalAccountId: account,
    pending: false,
    row: {
      externalId: id,
      bookedAt,
      amountPence,
      counterparty: "Someone",
      reference: null,
      description: id,
      spendingCategory: null,
      tags: [],
      raw: { plaid_transaction_id: id },
    },
    ...extra,
  };
}

const DETAILS: ConnectionDetails = {
  externalId: "item_1",
  institutionId: "ins_starling",
  institutionName: "Starling Bank",
  consentExpiresAt: new Date("2027-03-01T00:00:00Z"),
  accounts: [
    { externalAccountId: "acc_current", name: "Current", mask: "4821", type: "depository", subtype: "checking", currency: "GBP" },
    { externalAccountId: "acc_savings", name: "Saver", mask: "1100", type: "depository", subtype: "savings", currency: "GBP" },
  ],
};

/** A provider that serves scripted sync pages, keyed by the cursor asked for. */
class FakeProvider implements BankFeedProvider {
  readonly id = "plaid" as const;
  pages = new Map<string, FeedSyncPage | BankFeedError>();
  calls: { credentials: string; cursor: string | null }[] = [];
  disconnected: string[] = [];

  async startConnection() {
    return { kind: "plaid_link" as const, linkToken: "link", expiresAt: "" };
  }
  async completeConnection() {
    return { credentials: "access-secret", externalId: "item_1" };
  }
  async getConnection() {
    return DETAILS;
  }
  async syncTransactions(credentials: string, cursor: string | null): Promise<FeedSyncPage> {
    this.calls.push({ credentials, cursor });
    const page = this.pages.get(cursor ?? "");
    if (!page) return { added: [], modified: [], removedIds: [], nextCursor: cursor ?? "c0", hasMore: false };
    if (page instanceof BankFeedError) {
      this.pages.delete(cursor ?? "");
      throw page;
    }
    return page;
  }
  async parseWebhook(): Promise<never> {
    throw new Error("not used");
  }
  async disconnect(credentials: string) {
    this.disconnected.push(credentials);
  }
}

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let userId: string;
let provider: FakeProvider;

beforeAll(() => {
  savedKey = process.env.SECRET_BOX_KEY;
  process.env.SECRET_BOX_KEY = KEY;
  resetServerEnvCache();
});

afterAll(() => {
  if (savedKey === undefined) delete process.env.SECRET_BOX_KEY;
  else process.env.SECRET_BOX_KEY = savedKey;
  resetServerEnvCache();
});

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Feeds Ltd" }))!.id;
  otherCompanyId = (await seedCompany(db, { name: "Other Ltd" }))!.id;
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_feeds", email: "feeds@example.com", name: "Fay", role: "admin" })
    .returning();
  userId = user!.id;
  provider = new FakeProvider();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function connect(forCompany = companyId) {
  return saveBankConnection({
    companyId: forCompany,
    userId: forCompany === companyId ? userId : null,
    provider: "plaid",
    completed: { credentials: "access-secret", externalId: "item_1" },
    details: DETAILS,
  });
}

async function txFor(accountId: string) {
  return db.select().from(bankTransactions).where(eq(bankTransactions.bankAccountId, accountId)).orderBy(bankTransactions.bookedAt);
}

describe("bank feed connections", () => {
  it("seals credentials and never stores them in the clear", async () => {
    const connection = await connect();
    expect(connection.credentialsSealed).toMatch(/^v1\./);
    expect(connection.credentialsSealed).not.toContain("access-secret");
    expect(connection).toMatchObject({ status: "active", institutionName: "Starling Bank", createdByUserId: userId });
  });

  it("won't let a second company take over a connection with the same provider id", async () => {
    await connect();
    await expect(connect(otherCompanyId)).rejects.toBeInstanceOf(BankConnectionError);
    const rows = await db.select().from(bankConnections);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.companyId).toBe(companyId);
  });

  it("starts the feed the day after an existing account's last CSV row", async () => {
    const [csvAccount] = await db.insert(bankAccounts).values({ companyId, name: "Starling Bank", provider: "starling" }).returning();
    await ingestBankRows(companyId, [
      { accountId: csvAccount!.id, rows: [tx("csv-1", "", "2026-10-30", -500).row, tx("csv-2", "", "2026-11-02", -700).row] },
    ]);
    expect(await defaultFeedStartDate(companyId, csvAccount!.id)).toBe("2026-11-03");

    const connection = await connect();
    const linked = await linkFeedAccount({
      companyId,
      connectionId: connection.id,
      account: DETAILS.accounts[0]!,
      target: { bankAccountId: csvAccount!.id },
      actorUserId: userId,
    });
    expect(linked).toMatchObject({
      id: csvAccount!.id,
      source: "feed",
      connectionId: connection.id,
      externalAccountId: "acc_current",
      accountMask: "4821",
      feedStartDate: "2026-11-03",
    });
  });

  it("won't link another company's bank account or connection", async () => {
    const connection = await connect();
    const [theirs] = await db.insert(bankAccounts).values({ companyId: otherCompanyId, name: "Theirs", provider: "monzo" }).returning();
    await expect(
      linkFeedAccount({ companyId, connectionId: connection.id, account: DETAILS.accounts[0]!, target: { bankAccountId: theirs!.id }, actorUserId: userId }),
    ).rejects.toBeInstanceOf(BankConnectionError);
    await expect(
      linkFeedAccount({
        companyId: otherCompanyId,
        connectionId: connection.id,
        account: DETAILS.accounts[0]!,
        target: { create: { provider: "monzo" } },
        actorUserId: null,
      }),
    ).rejects.toBeInstanceOf(BankConnectionError);
    expect(await getBankConnection(otherCompanyId, connection.id)).toBeNull();
  });

  it("disconnects at the provider, drops the credentials and keeps the transactions", async () => {
    const connection = await connect();
    const account = await linkFeedAccount({
      companyId,
      connectionId: connection.id,
      account: DETAILS.accounts[0]!,
      target: { create: { provider: "starling" } },
      actorUserId: userId,
    });
    provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });
    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });

    await revokeBankConnection({ companyId, connectionId: connection.id, actorUserId: userId, provider });
    expect(provider.disconnected).toEqual(["access-secret"]);

    const [after] = await db.select().from(bankConnections).where(eq(bankConnections.id, connection.id));
    expect(after).toMatchObject({ status: "revoked", credentialsSealed: null, revokedByUserId: userId });
    const [acc] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, account.id));
    expect(acc).toMatchObject({ source: "csv", connectionId: null });
    expect(await txFor(account.id)).toHaveLength(1);

    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    expect(result).toMatchObject({ ok: false, reason: "revoked" });
  });
});

describe("syncBankConnection", () => {
  async function connectAndLinkCurrent(feedStartDate?: string | null) {
    const connection = await connect();
    const account = await linkFeedAccount({
      companyId,
      connectionId: connection.id,
      account: DETAILS.accounts[0]!,
      target: { create: { provider: "starling" } },
      feedStartDate,
      actorUserId: userId,
    });
    return { connection, account };
  }

  it("imports booked rows across pages, skips pending, unlinked and non-GBP, and saves the cursor", async () => {
    const { connection, account } = await connectAndLinkCurrent();
    const nonGbp = tx("t-eur", "acc_current", "2026-11-05", -2500);
    nonGbp.row.skipReason = "non_gbp";
    provider.pages.set("", {
      added: [tx("t1", "acc_current", "2026-11-03", -1840), tx("t-pending", "acc_current", "2026-11-04", -999, { pending: true })],
      modified: [],
      removedIds: [],
      nextCursor: "c1",
      hasMore: true,
    });
    provider.pages.set("c1", {
      added: [tx("t2", "acc_current", "2026-11-04", 120000), tx("t-saver", "acc_savings", "2026-11-04", 5000), nonGbp],
      modified: [],
      removedIds: ["gone-1"],
      nextCursor: "c2",
      hasMore: false,
    });

    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider, actorUserId: userId });
    expect(result).toMatchObject({
      ok: true,
      fetched: 4,
      inserted: 2,
      skipped: 0,
      skippedNonGbp: 1,
      skippedUnlinked: 1,
      skippedBeforeStart: 0,
      removed: 1,
    });
    expect(provider.calls.map((c) => c.credentials)).toEqual(["access-secret", "access-secret"]);
    expect((await txFor(account.id)).map((t) => [t.externalId, t.amountPence])).toEqual([
      ["t1", -1840],
      ["t2", 120000],
    ]);

    const [after] = await db.select().from(bankConnections).where(eq(bankConnections.id, connection.id));
    expect(after).toMatchObject({ syncCursor: "c2", status: "active", lastErrorCode: null });
    expect(after!.lastSyncedAt).not.toBeNull();

    const runs = await db.select().from(bankSyncRuns).where(eq(bankSyncRuns.connectionId, connection.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: "initial", inserted: 2, skippedUnlinked: 1, removed: 1, errorCode: null });
    expect(runs[0]!.finishedAt).not.toBeNull();

    const audits = await db.select().from(auditLog).where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "bank.feed_sync")));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]!.meta)).not.toContain("access-secret");
  });

  it("dedupes rows a later sync sends again", async () => {
    const { connection, account } = await connectAndLinkCurrent();
    const page: FeedSyncPage = { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false };
    provider.pages.set("", page);
    provider.pages.set("c1", { ...page, modified: [tx("t1", "acc_current", "2026-11-03", -100)], added: [], nextCursor: "c2" });

    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    const second = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    expect(second).toMatchObject({ ok: true, inserted: 0, skipped: 1 });
    expect(provider.calls.at(-1)?.cursor).toBe("c1");
    expect(await txFor(account.id)).toHaveLength(1);
  });

  it("leaves rows before the feed start date to the CSV history", async () => {
    const { connection, account } = await connectAndLinkCurrent("2026-11-03");
    provider.pages.set("", {
      added: [tx("old", "acc_current", "2026-11-02", -100), tx("new", "acc_current", "2026-11-03", -200)],
      modified: [],
      removedIds: [],
      nextCursor: "c1",
      hasMore: false,
    });
    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    expect(result).toMatchObject({ ok: true, inserted: 1, skippedBeforeStart: 1 });
    expect((await txFor(account.id)).map((t) => t.externalId)).toEqual(["new"]);
  });

  it("starts again from the saved cursor when the data changes mid-sync", async () => {
    const { connection, account } = await connectAndLinkCurrent();
    provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: true });
    provider.pages.set("c1", new BankFeedError("changed", "restart", "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"));

    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    expect(result).toMatchObject({ ok: true, inserted: 1 });
    expect(provider.calls.map((c) => c.cursor)).toEqual([null, "c1", null, "c1"]);
    expect(await txFor(account.id)).toHaveLength(1);
  });

  it("asks for reauth on a login error and keeps the old cursor", async () => {
    const { connection } = await connectAndLinkCurrent();
    await db.update(bankConnections).set({ syncCursor: "c5" }).where(eq(bankConnections.id, connection.id));
    provider.pages.set("c5", new BankFeedError("login changed", "reauth", "ITEM_LOGIN_REQUIRED"));

    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    expect(result).toMatchObject({ ok: false, reason: "reauth" });

    const [after] = await db.select().from(bankConnections).where(eq(bankConnections.id, connection.id));
    expect(after).toMatchObject({ status: "reauth_required", syncCursor: "c5", lastErrorCode: "ITEM_LOGIN_REQUIRED" });
    const [run] = await db.select().from(bankSyncRuns).where(eq(bankSyncRuns.connectionId, connection.id));
    expect(run).toMatchObject({ errorCode: "ITEM_LOGIN_REQUIRED", inserted: 0 });
  });

  it("keeps the status on a temporary failure", async () => {
    const { connection } = await connectAndLinkCurrent();
    provider.pages.set("", new BankFeedError("bank down", "retry", "INSTITUTION_DOWN"));
    const result = await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    expect(result).toMatchObject({ ok: false, reason: "retry" });
    const [after] = await db.select().from(bankConnections).where(eq(bankConnections.id, connection.id));
    expect(after).toMatchObject({ status: "active", lastErrorCode: "INSTITUTION_DOWN" });
  });

  it("refuses to sync another company's connection and never writes into its accounts", async () => {
    const { connection } = await connectAndLinkCurrent();
    await expect(
      syncBankConnection({ companyId: otherCompanyId, connectionId: connection.id, trigger: "manual", provider }),
    ).rejects.toThrow("not found");
    expect(provider.calls).toHaveLength(0);
    expect(await db.select().from(bankSyncRuns)).toHaveLength(0);
  });

  it("only imports into accounts of the connection's own company", async () => {
    const { connection } = await connectAndLinkCurrent();
    // Another company's account that happens to share the external id, linked to nothing.
    const [theirs] = await db
      .insert(bankAccounts)
      .values({ companyId: otherCompanyId, name: "Theirs", provider: "starling", externalAccountId: "acc_current" })
      .returning();
    provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });
    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    expect(await txFor(theirs!.id)).toHaveLength(0);
  });

  it("fetches nothing until an account is linked, then brings its whole history", async () => {
    const connection = await connect();
    provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });

    expect(await syncBankConnection({ companyId, connectionId: connection.id, trigger: "webhook", provider })).toMatchObject({
      ok: true,
      fetched: 0,
    });
    expect(provider.calls).toHaveLength(0);
    expect((await getBankConnection(companyId, connection.id))!.syncCursor).toBeNull();

    const account = await linkFeedAccount({
      companyId,
      connectionId: connection.id,
      account: DETAILS.accounts[0]!,
      target: { create: { provider: "starling" } },
      feedStartDate: null,
      actorUserId: userId,
    });
    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    expect((await txFor(account.id)).map((t) => t.externalId)).toEqual(["t1"]);
  });

  it("starts again from the beginning when another account is linked, even mid-sync", async () => {
    const { connection } = await connectAndLinkCurrent();
    provider.pages.set("", { added: [tx("s1", "acc_savings", "2026-11-03", 500)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });
    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
    expect((await getBankConnection(companyId, connection.id))!.syncCursor).toBe("c1");

    // Someone links the savings account while a sync is fetching.
    const fetch = provider.syncTransactions.bind(provider);
    provider.syncTransactions = async (credentials, cursor) => {
      const page = await fetch(credentials, cursor);
      await linkFeedAccount({
        companyId,
        connectionId: connection.id,
        account: DETAILS.accounts[1]!,
        target: { create: { provider: "starling" } },
        feedStartDate: null,
        actorUserId: userId,
      });
      provider.syncTransactions = fetch;
      return page;
    };
    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    expect((await getBankConnection(companyId, connection.id))!.syncCursor).toBeNull();

    await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider });
    const [savings] = await db.select().from(bankAccounts).where(eq(bankAccounts.externalAccountId, "acc_savings"));
    expect((await txFor(savings!.id)).map((t) => t.externalId)).toEqual(["s1"]);
  });

  describe("transactions the bank changes", () => {
    async function syncChange(change: FeedTransaction) {
      const { connection, account } = await connectAndLinkCurrent();
      provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });
      provider.pages.set("c1", { added: [], modified: [change], removedIds: [], nextCursor: "c2", hasMore: false });
      await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
      const [row] = await txFor(account.id);
      return {
        row: row!,
        account,
        changed: () => syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider }),
      };
    }

    it("updates a row nobody has reconciled and keeps its category", async () => {
      const { row, account, changed } = await syncChange(tx("t1", "acc_current", "2026-11-04", -125, {}));
      await db.update(bankTransactions).set({ spendingCategory: "Software" }).where(eq(bankTransactions.id, row.id));
      await db.insert(reconciliationMatches).values({ bankTransactionId: row.id, matchType: "other_income", confirmed: false });

      const result = await changed();
      expect(result).toMatchObject({ ok: true, inserted: 0, updated: 1, changedForReview: 0, skipped: 0 });
      const [after] = await txFor(account.id);
      expect(after).toMatchObject({ id: row.id, bookedAt: "2026-11-04", amountPence: -125, spendingCategory: "Software", bankRevision: null });
      // The suggestion made against the old amount is worked out again.
      expect(await db.select().from(reconciliationMatches).where(eq(reconciliationMatches.bankTransactionId, row.id))).toHaveLength(0);

      const [run] = await db.select().from(bankSyncRuns).where(eq(bankSyncRuns.trigger, "scheduled"));
      expect(run).toMatchObject({ updated: 1, changedForReview: 0 });
    });

    it("leaves a reconciled row alone and flags the bank's version for review", async () => {
      const { row, account, changed } = await syncChange(tx("t1", "acc_current", "2026-11-03", -125));
      await db.insert(reconciliationMatches).values({ bankTransactionId: row.id, matchType: "other_income", confirmed: true });

      expect(await changed()).toMatchObject({ ok: true, updated: 0, changedForReview: 1 });
      const [after] = await txFor(account.id);
      expect(after!.amountPence).toBe(-100);
      expect(after!.bankRevision).toMatchObject({ amountPence: -125, bookedAt: "2026-11-03" });

      expect(await acceptBankRevision(companyId, row.id)).toMatchObject({ ok: false });
      expect(await acceptBankRevision(otherCompanyId, row.id)).toEqual({ ok: false, error: "Transaction not found" });
      expect(await keepAlfaVersion(otherCompanyId, row.id)).toBe(false);

      await db.delete(reconciliationMatches).where(eq(reconciliationMatches.bankTransactionId, row.id));
      expect(await acceptBankRevision(companyId, row.id)).toEqual({ ok: true });
      const [taken] = await txFor(account.id);
      expect(taken).toMatchObject({ amountPence: -125, bankRevision: null });
    });

    it("leaves a row in the locked period alone until someone keeps Alfa's version", async () => {
      const { row, account, changed } = await syncChange(tx("t1", "acc_current", "2026-11-03", -125));
      await db.update(companies).set({ booksLockedThrough: "2026-11-30" }).where(eq(companies.id, companyId));

      expect(await changed()).toMatchObject({ ok: true, updated: 0, changedForReview: 1 });
      expect((await txFor(account.id))[0]!.amountPence).toBe(-100);
      expect(await acceptBankRevision(companyId, row.id)).toMatchObject({ ok: false });
      expect(await keepAlfaVersion(companyId, row.id)).toBe(true);
      expect((await txFor(account.id))[0]).toMatchObject({ amountPence: -100, bankRevision: null });
    });

    it("imports a row sent and then changed in the same sync once, as changed", async () => {
      const { connection, account } = await connectAndLinkCurrent();
      provider.pages.set("", {
        added: [tx("t1", "acc_current", "2026-11-03", -100)],
        modified: [tx("t1", "acc_current", "2026-11-03", -150)],
        removedIds: [],
        nextCursor: "c1",
        hasMore: false,
      });
      expect(await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider })).toMatchObject({
        ok: true,
        inserted: 1,
      });
      expect((await txFor(account.id)).map((t) => t.amountPence)).toEqual([-150]);
    });

    it("flags a row the bank withdrew, and removes it only when someone says so", async () => {
      const { connection, account } = await connectAndLinkCurrent();
      provider.pages.set("", { added: [tx("t1", "acc_current", "2026-11-03", -100)], modified: [], removedIds: [], nextCursor: "c1", hasMore: false });
      provider.pages.set("c1", { added: [], modified: [], removedIds: ["t1", "never_had"], nextCursor: "c2", hasMore: false });
      await syncBankConnection({ companyId, connectionId: connection.id, trigger: "initial", provider });
      const [row] = await txFor(account.id);

      expect(await syncBankConnection({ companyId, connectionId: connection.id, trigger: "scheduled", provider })).toMatchObject({
        ok: true,
        removed: 2,
        changedForReview: 1,
      });
      expect((await txFor(account.id))[0]!.bankRevision).toMatchObject({ withdrawn: true });

      await db.insert(reconciliationMatches).values({ bankTransactionId: row!.id, matchType: "other_income", confirmed: true });
      expect(await acceptBankRevision(companyId, row!.id)).toMatchObject({ ok: false });
      expect(await acceptBankRevision(otherCompanyId, row!.id)).toEqual({ ok: false, error: "Transaction not found" });
      expect(await txFor(account.id)).toHaveLength(1);

      await db.delete(reconciliationMatches).where(eq(reconciliationMatches.bankTransactionId, row!.id));
      expect(await acceptBankRevision(companyId, row!.id)).toEqual({ ok: true });
      expect(await txFor(account.id)).toHaveLength(0);
    });

    it("imports a change to a row Alfa never had", async () => {
      const { account, changed } = await syncChange(tx("t2", "acc_current", "2026-11-05", -300));
      expect(await changed()).toMatchObject({ ok: true, inserted: 1, updated: 0, skipped: 0 });
      expect((await txFor(account.id)).map((t) => [t.externalId, t.amountPence])).toEqual([
        ["t1", -100],
        ["t2", -300],
      ]);
    });
  });
});
