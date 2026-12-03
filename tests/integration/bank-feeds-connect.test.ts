import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankConnections, bankSyncRuns, bankTransactions, users } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";
import type { BankFeedProvider, ConnectionDetails, FeedSyncPage, StartConnectionInput } from "@/lib/bank/feeds/types";
import type { ParsedBankRow } from "@/lib/bank/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@/lib/notifications/push", () => ({ sendPushToUser: vi.fn(async () => undefined) }));

const entitled = { value: true };
vi.mock("@/lib/billing/entitlements", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/entitlements")>();
  return {
    ...actual,
    getEntitlements: vi.fn(async () => ({ readOnly: false, liveBankFeed: entitled.value })),
  };
});

const ENV = {
  BANK_FEEDS_ENABLED: "true",
  PLAID_CLIENT_ID: "cid",
  PLAID_SECRET: "secret",
  PLAID_ENV: "sandbox",
  SECRET_BOX_KEY: Buffer.alloc(32, 5).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const connect = await import("@/lib/bank/feeds/connect");
const { BankConnectionError, revokeBankConnection } = await import("@/lib/bank/feeds/connections");
const { syncBankConnection } = await import("@/lib/bank/feeds/sync");
const { clearPossibleDuplicate } = await import("@/lib/bank/feeds/duplicates");
const { ingestBankRows } = await import("@/lib/bank/ingest");

const DETAILS: ConnectionDetails = {
  externalId: "item_9",
  institutionId: "ins_starling",
  institutionName: "Starling Bank",
  consentExpiresAt: new Date("2027-03-01T00:00:00Z"),
  accounts: [
    { externalAccountId: "acc_current", name: "Business Account", mask: "4821", type: "depository", subtype: "checking", currency: "GBP" },
    { externalAccountId: "acc_eur", name: "Euro Account", mask: "7700", type: "depository", subtype: "checking", currency: "EUR" },
  ],
};

class FakeProvider implements BankFeedProvider {
  readonly id = "plaid" as const;
  details: ConnectionDetails = DETAILS;
  started: StartConnectionInput[] = [];
  page: FeedSyncPage = { added: [], modified: [], removedIds: [], nextCursor: "c1", hasMore: false };
  async startConnection(input: StartConnectionInput) {
    this.started.push(input);
    return { kind: "plaid_link" as const, linkToken: "link-sandbox-abc", expiresAt: "2026-12-03T12:00:00Z" };
  }
  async completeConnection(publicToken: string) {
    expect(publicToken).toBe("public-sandbox-1");
    return { credentials: "access-sandbox-1", externalId: "item_9" };
  }
  async getConnection() {
    return this.details;
  }
  async syncTransactions() {
    return this.page;
  }
  async parseWebhook(): Promise<never> {
    throw new Error("not used");
  }
  async disconnect() {}
}

function row(externalId: string, bookedAt: string, amountPence: number, counterparty: string | null, feed: boolean): ParsedBankRow {
  return {
    externalId,
    bookedAt,
    amountPence,
    counterparty,
    reference: null,
    description: null,
    spendingCategory: null,
    tags: [],
    raw: feed ? { plaid_transaction_id: externalId } : { source: "csv" },
  };
}

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let userId: string;
let provider: FakeProvider;

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  resetServerEnvCache();
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetServerEnvCache();
});

beforeEach(async () => {
  entitled.value = true;
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Connect Ltd" }))!.id;
  otherCompanyId = (await seedCompany(db, { name: "Elsewhere Ltd" }))!.id;
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_connect", email: "connect@example.com", name: "Cai", role: "admin" })
    .returning();
  userId = user!.id;
  provider = new FakeProvider();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function newConnection(forCompany = companyId) {
  return connect.completeBankFeedLink({ companyId: forCompany, userId, publicToken: "public-sandbox-1", provider });
}

describe("access", () => {
  it("is off until switched on, and needs a plan with bank feeds", async () => {
    expect(await connect.bankFeedsAccess(companyId)).toBe("available");

    entitled.value = false;
    expect(await connect.bankFeedsAccess(companyId)).toBe("not_entitled");
    await expect(connect.startBankFeedLink({ companyId, userId, provider })).rejects.toBeInstanceOf(BankConnectionError);
    expect(provider.started).toHaveLength(0);

    process.env.BANK_FEEDS_ENABLED = "false";
    resetServerEnvCache();
    try {
      expect(await connect.bankFeedsAccess(companyId)).toBe("not_enabled");
    } finally {
      process.env.BANK_FEEDS_ENABLED = "true";
      resetServerEnvCache();
    }
  });
});

describe("connecting", () => {
  it("starts Link with Alfa's user id and the registered redirect", async () => {
    const started = await connect.startBankFeedLink({ companyId, userId, provider });
    expect(started.linkToken).toBe("link-sandbox-abc");
    expect(provider.started[0]).toEqual({
      clientUserId: userId,
      redirectUri: "https://alfa.example/settings/bank-feeds/oauth",
      webhookUrl: `https://alfa.example/api/bank-feeds/webhook?company=${companyId}`,
      credentials: undefined,
    });
  });

  it("stores a new connection and uses its credentials for update mode", async () => {
    const { connectionId } = await newConnection();
    const [stored] = await db.select().from(bankConnections).where(eq(bankConnections.id, connectionId));
    expect(stored).toMatchObject({ companyId, externalId: "item_9", institutionName: "Starling Bank", status: "active" });

    await connect.startBankFeedLink({ companyId, userId, connectionId, provider });
    expect(provider.started.at(-1)?.credentials).toBe("access-sandbox-1");

    await expect(
      connect.startBankFeedLink({ companyId: otherCompanyId, userId, connectionId, provider }),
    ).rejects.toBeInstanceOf(BankConnectionError);
  });

  it("brings a connection back to active once consent is reconfirmed", async () => {
    const { connectionId } = await newConnection();
    await db
      .update(bankConnections)
      .set({ status: "reauth_required", lastErrorCode: "ITEM_LOGIN_REQUIRED" })
      .where(eq(bankConnections.id, connectionId));
    provider.details = { ...DETAILS, consentExpiresAt: new Date("2027-06-01T00:00:00Z") };

    await connect.reconfirmBankConnection({ companyId, userId, connectionId, provider });
    const [after] = await db.select().from(bankConnections).where(eq(bankConnections.id, connectionId));
    expect(after).toMatchObject({ status: "active", lastErrorCode: null });
    expect(after!.consentExpiresAt?.toISOString()).toBe("2027-06-01T00:00:00.000Z");
  });
});

describe("linking accounts", () => {
  it("offers the company's own accounts with where each feed would start", async () => {
    const [csv] = await db.insert(bankAccounts).values({ companyId, name: "Starling Bank", provider: "starling" }).returning();
    await ingestBankRows(companyId, [{ accountId: csv!.id, rows: [row("c1", "2026-11-20", -500, "Tesco", false)] }]);
    await db.insert(bankAccounts).values({ companyId: otherCompanyId, name: "Not yours", provider: "starling" });
    const { connectionId } = await newConnection();

    const linkable = await connect.getLinkableAccounts({ companyId, connectionId, provider });
    expect(linkable.institutionName).toBe("Starling Bank");
    expect(linkable.feedAccounts.map((a) => a.externalAccountId)).toEqual(["acc_current", "acc_eur"]);
    expect(linkable.alfaAccounts).toEqual([
      { id: csv!.id, name: "Starling Bank", provider: "starling", linkedElsewhere: false, defaultFeedStartDate: "2026-11-21" },
    ]);
  });

  it("links an existing account, creates a new one, skips the rest", async () => {
    const [csv] = await db.insert(bankAccounts).values({ companyId, name: "Starling Bank", provider: "starling" }).returning();
    await ingestBankRows(companyId, [{ accountId: csv!.id, rows: [row("c1", "2026-11-20", -500, "Tesco", false)] }]);
    const { connectionId } = await newConnection();

    const result = await connect.linkBankFeedAccounts({
      companyId,
      userId,
      connectionId,
      provider,
      choices: [
        { externalAccountId: "acc_current", target: { bankAccountId: csv!.id } },
        { externalAccountId: "acc_eur", target: "skip" },
      ],
    });
    expect(result.linked).toBe(1);
    const [linked] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, csv!.id));
    expect(linked).toMatchObject({ source: "feed", connectionId, externalAccountId: "acc_current", feedStartDate: "2026-11-21" });

    // Linking the skipped one later, into a new account named after it.
    await connect.linkBankFeedAccounts({
      companyId,
      userId,
      connectionId,
      provider,
      choices: [{ externalAccountId: "acc_eur", target: "new", feedStartDate: null }],
    });
    const created = await db.select().from(bankAccounts).where(eq(bankAccounts.externalAccountId, "acc_eur"));
    expect(created[0]).toMatchObject({ companyId, name: "Euro Account (7700)", provider: "starling", feedStartDate: null });
  });

  it("only links accounts the provider says are behind the connection", async () => {
    const { connectionId } = await newConnection();
    await expect(
      connect.linkBankFeedAccounts({
        companyId,
        userId,
        connectionId,
        provider,
        choices: [{ externalAccountId: "acc_made_up", target: "new" }],
      }),
    ).rejects.toThrow("isn't part of this bank connection");
  });

  it("won't put two accounts at the bank into one Alfa account", async () => {
    const [csv] = await db.insert(bankAccounts).values({ companyId, name: "Starling Bank", provider: "starling" }).returning();
    const { connectionId } = await newConnection();
    await expect(
      connect.linkBankFeedAccounts({
        companyId,
        userId,
        connectionId,
        provider,
        choices: [
          { externalAccountId: "acc_current", target: { bankAccountId: csv!.id } },
          { externalAccountId: "acc_eur", target: { bankAccountId: csv!.id } },
        ],
      }),
    ).rejects.toBeInstanceOf(BankConnectionError);
    const [untouched] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, csv!.id));
    expect(untouched!.connectionId).toBeNull();
  });
});

describe("listing", () => {
  it("shows live connections with their accounts and latest sync, never another company's", async () => {
    const { connectionId } = await newConnection();
    await connect.linkBankFeedAccounts({
      companyId,
      userId,
      connectionId,
      provider,
      choices: [{ externalAccountId: "acc_current", target: "new" }],
    });
    provider.page = { ...provider.page, added: [{ externalAccountId: "acc_current", pending: false, row: row("t1", "2026-11-25", -100, "Tesco", true) }] };
    await syncBankConnection({ companyId, connectionId, trigger: "initial", provider });

    const listed = await connect.listBankConnections(companyId);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: connectionId, institutionName: "Starling Bank", status: "active" });
    expect(listed[0]!.accounts.map((a) => a.mask)).toEqual(["4821"]);
    expect(listed[0]!.latestRun).toMatchObject({ trigger: "initial", inserted: 1 });
    expect(connect.syncInProgress(listed[0]!.latestRun)).toBe(false);

    expect(await connect.listBankConnections(otherCompanyId)).toEqual([]);
    expect(await connect.bankFeedsStatusLine(companyId)).toMatchObject({ connected: 1, needsAttention: false });

    await revokeBankConnection({ companyId, connectionId, actorUserId: userId, provider });
    expect(await connect.listBankConnections(companyId)).toEqual([]);
    expect(await connect.bankFeedsStatusLine(companyId)).toBeNull();
  });

  it("stops showing a run as in progress once it has clearly been cut off", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const run = { trigger: "initial" as const, finishedAt: null, inserted: 0, errorMessage: null };
    expect(connect.syncInProgress({ ...run, startedAt: new Date("2026-12-03T11:55:00Z") }, now)).toBe(true);
    expect(connect.syncInProgress({ ...run, startedAt: new Date("2026-12-03T11:30:00Z") }, now)).toBe(false);
  });
});

describe("possible duplicates", () => {
  async function linkedAccountWithCsv(csvRows: ParsedBankRow[]) {
    const [account] = await db.insert(bankAccounts).values({ companyId, name: "Starling Bank", provider: "starling" }).returning();
    await ingestBankRows(companyId, [{ accountId: account!.id, rows: csvRows }]);
    const { connectionId } = await newConnection();
    await connect.linkBankFeedAccounts({
      companyId,
      userId,
      connectionId,
      provider,
      // From the start of the CSV history, so the feed overlaps it.
      choices: [{ externalAccountId: "acc_current", target: { bankAccountId: account!.id }, feedStartDate: "2026-11-01" }],
    });
    return { accountId: account!.id, connectionId };
  }

  function feed(rows: ParsedBankRow[]) {
    provider.page = {
      added: rows.map((r) => ({ externalAccountId: "acc_current", pending: false, row: r })),
      modified: [],
      removedIds: [],
      nextCursor: "c1",
      hasMore: false,
    };
  }

  async function flags(accountId: string) {
    const rows = await db.select().from(bankTransactions).where(eq(bankTransactions.bankAccountId, accountId));
    return Object.fromEntries(rows.map((r) => [r.externalId, r.possibleDuplicateOfId]));
  }

  it("flags a feed row matching a CSV row on date, amount and payee, once per CSV row", async () => {
    const { accountId, connectionId } = await linkedAccountWithCsv([
      row("csv-tesco", "2026-11-10", -1840, "TESCO STORES 2041", false),
      row("csv-rent", "2026-11-11", -95000, "Landlord Ltd", false),
    ]);
    feed([
      row("p-tesco-1", "2026-11-10", -1840, "Tesco Stores", true),
      row("p-tesco-2", "2026-11-10", -1840, "Tesco Stores", true),
      row("p-rent", "2026-11-11", -90000, "Landlord Ltd", true),
      row("p-coffee", "2026-11-11", -350, "Pret", true),
    ]);

    const result = await syncBankConnection({ companyId, connectionId, trigger: "initial", provider });
    expect(result).toMatchObject({ ok: true, inserted: 4, possibleDuplicates: 1 });

    const byId = Object.fromEntries(
      (await db.select().from(bankTransactions).where(eq(bankTransactions.bankAccountId, accountId))).map((r) => [r.externalId, r.id]),
    );
    const flagged = await flags(accountId);
    expect(flagged["p-tesco-1"]).toBe(byId["csv-tesco"]);
    expect(flagged["p-tesco-2"]).toBeNull();
    expect(flagged["p-rent"]).toBeNull();
    expect(flagged["p-coffee"]).toBeNull();

    // Only the company that owns it can clear the flag.
    expect(await clearPossibleDuplicate(otherCompanyId, byId["p-tesco-1"]!)).toBe(false);
    expect(await clearPossibleDuplicate(companyId, byId["p-tesco-1"]!)).toBe(true);
    expect((await flags(accountId))["p-tesco-1"]).toBeNull();
  });

  it("doesn't flag a different payee on the same day and amount", async () => {
    const { accountId, connectionId } = await linkedAccountWithCsv([row("csv-a", "2026-11-10", -500, "Amazon", false)]);
    feed([row("p-b", "2026-11-10", -500, "Deliveroo", true)]);
    await syncBankConnection({ companyId, connectionId, trigger: "initial", provider });
    expect((await flags(accountId))["p-b"]).toBeNull();
    const [run] = await db.select().from(bankSyncRuns).where(eq(bankSyncRuns.connectionId, connectionId));
    expect(run!.inserted).toBe(1);
  });
});
