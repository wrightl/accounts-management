import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankConnections, bankSyncRuns, companies, notifications, platformLogs, users } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";
import {
  BankFeedError,
  type BankFeedProvider,
  type ConnectionDetails,
  type FeedSyncPage,
  type FeedWebhookEvent,
} from "@/lib/bank/feeds/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@/lib/notifications/push", () => ({ sendPushToUser: vi.fn(async () => undefined) }));

const entitled = new Map<string, boolean>();
vi.mock("@/lib/billing/entitlements", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/entitlements")>();
  return {
    ...actual,
    getEntitlements: vi.fn(async (companyId: string) => ({ readOnly: false, liveBankFeed: entitled.get(companyId) ?? true })),
  };
});

const ENV = {
  BANK_FEEDS_ENABLED: "true",
  PLAID_CLIENT_ID: "cid",
  PLAID_SECRET: "secret",
  SECRET_BOX_KEY: Buffer.alloc(32, 3).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { saveBankConnection, linkFeedAccount, revokeAllBankConnections } = await import("@/lib/bank/feeds/connections");
const { syncBankConnection, FAILURES_BEFORE_ERROR } = await import("@/lib/bank/feeds/sync");
const { syncAllBankFeeds, CONSENT_EXPIRED } = await import("@/lib/bank/feeds/scheduled");
const { scanBankConsentExpiring } = await import("@/lib/bank/feeds/notify");
const { handleBankFeedWebhook } = await import("@/lib/bank/feeds/webhook");
const { syncBankFeedNow, SYNC_NOW_LIMIT } = await import("@/lib/bank/feeds/connect");

const NOW = new Date("2026-12-03T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function details(externalId: string, consentExpiresAt: Date | null = new Date(NOW.getTime() + 60 * DAY)): ConnectionDetails {
  return {
    externalId,
    institutionId: "ins_monzo",
    institutionName: "Monzo",
    consentExpiresAt,
    accounts: [{ externalAccountId: `${externalId}_acc`, name: "Current", mask: "1234", type: "depository", subtype: "checking", currency: "GBP" }],
  };
}

class FakeProvider implements BankFeedProvider {
  readonly id = "plaid" as const;
  failWith: BankFeedError | null = null;
  synced: string[] = [];
  disconnected: string[] = [];
  async startConnection() {
    return { kind: "plaid_link" as const, linkToken: "link", expiresAt: "" };
  }
  async completeConnection() {
    return { credentials: "tok", externalId: "x" };
  }
  async getConnection() {
    return details("x");
  }
  async syncTransactions(credentials: string): Promise<FeedSyncPage> {
    this.synced.push(credentials);
    if (this.failWith) throw this.failWith;
    return { added: [], modified: [], removedIds: [], nextCursor: "c1", hasMore: false };
  }
  async disconnect(credentials: string) {
    this.disconnected.push(credentials);
  }
  async parseWebhook(): Promise<FeedWebhookEvent> {
    throw new Error("not used");
  }
}

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let adminId: string;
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
  entitled.clear();
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Lifecycle Ltd" }))!.id;
  otherCompanyId = (await seedCompany(db, { name: "Neighbour Ltd" }))!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_life", email: "life@example.com", name: "Lee", role: "admin" })
    .returning();
  adminId = admin!.id;
  provider = new FakeProvider();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

/** A live connection with one linked account, credentials "tok-<externalId>". */
async function connection(externalId: string, opts: { forCompany?: string; consentExpiresAt?: Date | null } = {}) {
  const forCompany = opts.forCompany ?? companyId;
  const d = details(externalId, opts.consentExpiresAt === undefined ? new Date(NOW.getTime() + 60 * DAY) : opts.consentExpiresAt);
  const saved = await saveBankConnection({
    companyId: forCompany,
    userId: null,
    provider: "plaid",
    completed: { credentials: `tok-${externalId}`, externalId },
    details: d,
  });
  await linkFeedAccount({
    companyId: forCompany,
    connectionId: saved.id,
    account: d.accounts[0]!,
    target: { create: { provider: "monzo" } },
    actorUserId: null,
  });
  return saved;
}

async function conn(id: string) {
  const [row] = await db.select().from(bankConnections).where(eq(bankConnections.id, id));
  return row!;
}

async function sentTo(userId: string, type: string) {
  return db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
}

describe("failures and backoff", () => {
  it("backs off after temporary failures, then marks the feed broken and tells people and platform admins", async () => {
    const c = await connection("item_flaky");
    provider.failWith = new BankFeedError("bank down", "retry", "INSTITUTION_DOWN");

    await syncBankConnection({ companyId, connectionId: c.id, trigger: "scheduled", provider });
    let row = await conn(c.id);
    expect(row).toMatchObject({ status: "active", consecutiveFailures: 1 });
    expect(row.nextSyncAfter!.getTime()).toBeGreaterThan(Date.now() + 50 * 60 * 1000);
    expect(await sentTo(adminId, "bank_feed.attention")).toHaveLength(0);

    for (let i = 1; i < FAILURES_BEFORE_ERROR; i++) {
      await syncBankConnection({ companyId, connectionId: c.id, trigger: "scheduled", provider });
    }
    row = await conn(c.id);
    expect(row).toMatchObject({ status: "error", consecutiveFailures: FAILURES_BEFORE_ERROR, lastErrorCode: "INSTITUTION_DOWN" });
    expect(await sentTo(adminId, "bank_feed.attention")).toHaveLength(1);
    const logs = await db.select().from(platformLogs).where(eq(platformLogs.source, "bank_feed_sync"));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.companyId).toBe(companyId);

    provider.failWith = null;
    await syncBankConnection({ companyId, connectionId: c.id, trigger: "manual", provider });
    expect(await conn(c.id)).toMatchObject({ status: "active", consecutiveFailures: 0, nextSyncAfter: null, lastErrorCode: null });
  });

  it("asks people to sign in again once, not on every failed sync", async () => {
    const c = await connection("item_login");
    provider.failWith = new BankFeedError("login", "reauth", "ITEM_LOGIN_REQUIRED");
    await syncBankConnection({ companyId, connectionId: c.id, trigger: "scheduled", provider });
    await syncBankConnection({ companyId, connectionId: c.id, trigger: "manual", provider });
    expect(await conn(c.id)).toMatchObject({ status: "reauth_required", nextSyncAfter: null });
    const sent = await sentTo(adminId, "bank_feed.attention");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.href).toBe(`/settings/bank-feeds?reconfirm=${c.id}`);
  });
});

describe("scheduled sync", () => {
  it("syncs live feeds, skipping ones waiting for a sign-in, backing off, without the plan, or suspended", async () => {
    const due = await connection("item_due");
    const reauth = await connection("item_reauth");
    await db.update(bankConnections).set({ status: "reauth_required" }).where(eq(bankConnections.id, reauth.id));
    const backingOff = await connection("item_backoff");
    await db
      .update(bankConnections)
      .set({ nextSyncAfter: new Date(NOW.getTime() + 60 * 60 * 1000) })
      .where(eq(bankConnections.id, backingOff.id));

    await connection("item_unpaid", { forCompany: otherCompanyId });
    entitled.set(otherCompanyId, false);

    const suspendedId = (await seedCompany(db, { name: "Paused Ltd" }))!.id;
    await connection("item_suspended", { forCompany: suspendedId });
    await db.update(companies).set({ suspendedAt: NOW }).where(eq(companies.id, suspendedId));

    const summary = await syncAllBankFeeds({ now: NOW, provider });
    expect(summary).toMatchObject({ synced: 1, failed: 0, notEntitled: 1, deferred: 0, expired: 0 });
    expect(provider.synced).toEqual(["tok-item_due"]);
    const runs = await db.select().from(bankSyncRuns).where(eq(bankSyncRuns.connectionId, due.id));
    expect(runs[0]!.trigger).toBe("scheduled");
  });

  it("stops a feed whose consent has run out, keeps its data and says so", async () => {
    const lapsed = await connection("item_lapsed", { consentExpiresAt: new Date(NOW.getTime() - DAY) });
    const summary = await syncAllBankFeeds({ now: NOW, provider });
    expect(summary).toMatchObject({ synced: 0, expired: 1 });
    expect(provider.synced).toEqual([]);
    expect(await conn(lapsed.id)).toMatchObject({ status: "reauth_required", lastErrorCode: CONSENT_EXPIRED });
    const [account] = await db.select().from(bankAccounts).where(eq(bankAccounts.connectionId, lapsed.id));
    expect(account!.source).toBe("feed");
    const sent = await sentTo(adminId, "bank_feed.attention");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("Your Monzo feed has stopped");
  });

  it("leaves the rest for the next run when time runs out", async () => {
    await connection("item_a");
    await connection("item_b");
    const summary = await syncAllBankFeeds({ now: NOW, provider, budgetMs: -1 });
    expect(summary).toMatchObject({ synced: 0, deferred: 2 });
  });
});

describe("consent reminders", () => {
  it("reminds 7 days and 1 day before, once each, and again for the next 90 days", async () => {
    const c = await connection("item_expiring", { consentExpiresAt: new Date(NOW.getTime() + 6 * DAY) });
    expect(await scanBankConsentExpiring(NOW)).toBe(1);
    expect(await scanBankConsentExpiring(NOW)).toBe(0);
    expect(await scanBankConsentExpiring(new Date(NOW.getTime() + 5.5 * DAY))).toBe(1);

    const sent = await sentTo(adminId, "bank_feed.consent_expiring");
    expect(sent.map((n) => n.title).sort()).toEqual(["Reconfirm your Monzo feed by tomorrow", "Reconfirm your Monzo feed within 6 days"]);
    expect(sent[0]!.href).toBe(`/settings/bank-feeds?reconfirm=${c.id}`);

    // Reconfirmed: a new expiry gets its own reminders.
    const next = new Date(NOW.getTime() + 96 * DAY);
    await db.update(bankConnections).set({ consentExpiresAt: next }).where(eq(bankConnections.id, c.id));
    expect(await scanBankConsentExpiring(new Date(next.getTime() - 3 * DAY))).toBe(1);
  });

  it("doesn't remind about a feed that's already stopped", async () => {
    const c = await connection("item_stopped", { consentExpiresAt: new Date(NOW.getTime() + 3 * DAY) });
    await db.update(bankConnections).set({ status: "reauth_required" }).where(eq(bankConnections.id, c.id));
    expect(await scanBankConsentExpiring(NOW)).toBe(0);
  });
});

describe("webhooks", () => {
  const event = (kind: FeedWebhookEvent["kind"], externalId: string, extra: Partial<FeedWebhookEvent> = {}): FeedWebhookEvent => ({
    kind,
    externalId,
    code: `TEST.${kind}`,
    ...extra,
  });

  it("syncs on new transactions, only for the company the webhook names", async () => {
    const c = await connection("item_hook");
    expect(await handleBankFeedWebhook({ companyId, provider, event: event("sync_available", "item_hook") })).toEqual({
      action: "sync",
      connectionId: c.id,
    });
    expect(
      await handleBankFeedWebhook({ companyId: otherCompanyId, provider, event: event("sync_available", "item_hook") }),
    ).toEqual({ action: "ignored", reason: "unknown connection" });

    entitled.set(companyId, false);
    expect(await handleBankFeedWebhook({ companyId, provider, event: event("sync_available", "item_hook") })).toMatchObject({
      action: "ignored",
    });
  });

  it("records a login problem, an expiry date and a repair", async () => {
    const c = await connection("item_events");
    await handleBankFeedWebhook({ companyId, provider, event: event("reauth", "item_events") });
    expect(await conn(c.id)).toMatchObject({ status: "reauth_required", lastErrorCode: "TEST.reauth" });
    expect(await sentTo(adminId, "bank_feed.attention")).toHaveLength(1);

    // While waiting for the sign-in, new-transaction webhooks are ignored.
    expect(await handleBankFeedWebhook({ companyId, provider, event: event("sync_available", "item_events") })).toMatchObject({
      action: "ignored",
    });

    const expires = new Date("2027-02-01T00:00:00Z");
    await handleBankFeedWebhook({ companyId, provider, event: event("consent_expiring", "item_events", { consentExpiresAt: expires }) });
    expect((await conn(c.id)).consentExpiresAt?.toISOString()).toBe(expires.toISOString());

    expect(await handleBankFeedWebhook({ companyId, provider, event: event("repaired", "item_events") })).toEqual({
      action: "sync",
      connectionId: c.id,
    });
    expect(await conn(c.id)).toMatchObject({ status: "active", lastErrorCode: null });
  });

  it("records a repair without syncing when the plan no longer includes feeds", async () => {
    const c = await connection("item_downgraded");
    await handleBankFeedWebhook({ companyId, provider, event: event("reauth", "item_downgraded") });
    entitled.set(companyId, false);
    expect(await handleBankFeedWebhook({ companyId, provider, event: event("repaired", "item_downgraded") })).toEqual({
      action: "updated",
      connectionId: c.id,
    });
    expect(await conn(c.id)).toMatchObject({ status: "active", lastErrorCode: null });
  });
});

describe("sync now", () => {
  it("is limited per connection and refused while the bank wants a sign-in", async () => {
    const c = await connection("item_now");
    for (let i = 0; i < SYNC_NOW_LIMIT.limit; i++) {
      await syncBankFeedNow({ companyId, userId: adminId, connectionId: c.id, provider });
    }
    await expect(syncBankFeedNow({ companyId, userId: adminId, connectionId: c.id, provider })).rejects.toThrow(
      "Try again in",
    );

    const other = await connection("item_now_reauth");
    await db.update(bankConnections).set({ status: "reauth_required" }).where(eq(bankConnections.id, other.id));
    await expect(syncBankFeedNow({ companyId, userId: adminId, connectionId: other.id, provider })).rejects.toThrow(
      "Sign in to your bank again",
    );
    await expect(
      syncBankFeedNow({ companyId: otherCompanyId, userId: adminId, connectionId: c.id, provider }),
    ).rejects.toThrow("not found");
  });
});

describe("deleting a company", () => {
  it("withdraws every live feed at the provider first", async () => {
    await connection("item_one");
    await connection("item_two");
    await connection("item_theirs", { forCompany: otherCompanyId });
    expect(await revokeAllBankConnections(companyId, provider)).toBe(2);
    expect(provider.disconnected.sort()).toEqual(["tok-item_one", "tok-item_two"]);
    const live = await db.select().from(bankConnections).where(eq(bankConnections.status, "active"));
    expect(live.map((c) => c.companyId)).toEqual([otherCompanyId]);
  });
});

describe("the assistant's company overview", () => {
  it("says how up to date the bank data is, for this company only", async () => {
    const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");
    const overview = ASSISTANT_TOOLS.find((t) => t.name === "company_overview")!;
    const run = async () =>
      (await overview.execute({ companyId, recordScope: "all", sources: [] }, {})) as {
        bankData: { latestTransactionDate: string | null; liveFeeds: { connected: number; needsReconnecting: boolean } | null };
      };

    expect((await run()).bankData).toMatchObject({ latestTransactionDate: null, liveFeeds: null });

    await connection("item_theirs", { forCompany: otherCompanyId });
    expect((await run()).bankData.liveFeeds).toBeNull();

    const c = await connection("item_overview");
    await db.update(bankConnections).set({ status: "reauth_required" }).where(eq(bankConnections.id, c.id));
    expect((await run()).bankData.liveFeeds).toMatchObject({ connected: 1, needsReconnecting: true });
  });
});
