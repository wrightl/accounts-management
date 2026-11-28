import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, hmrcConnections, itsaBusinesses, itsaObligations, users } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const ENV = {
  HMRC_CLIENT_ID: "client-id",
  HMRC_CLIENT_SECRET: "client-secret",
  HMRC_ENV: "sandbox",
  HMRC_CONNECT_ENABLED: "true",
  HMRC_ITSA_ENABLED: "true",
  SECRET_BOX_KEY: Buffer.alloc(32, 7).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { completeHmrcConnect, startHmrcConnect } = await import("@/lib/hmrc/connections");
const { HmrcApiError } = await import("@/lib/hmrc/client");
const { companiesToSyncItsa, getStoredItsa, itsaErrorMessage, linkItsaBusiness, syncItsaFromHmrc } = await import(
  "@/lib/hmrc/itsa"
);
const { getIncomeTaxSettings, openNino, saveNino, saveQualifyingIncome, sealNino } = await import(
  "@/lib/income-tax/settings"
);
const { syncAllItsa } = await import("@/lib/hmrc/vat-obligations-cron");
const { getDeadlines } = await import("@/lib/deadlines/queries");
const { setDeadlineDone } = await import("@/lib/deadlines/filings");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

const NOW = new Date("2026-12-01T10:00:00Z");
const NINO = "AB123456C";
const SE = "XAIS12345678910";
const SE2 = "XAIS12345678911";

const BATCH = {
  method: "BATCH_PROCESS_DIRECT" as const,
  userId: null,
  companyId: "",
  osUser: "test",
  deviceId: "beec798b-b366-47fa-b1f8-92cede14a1ce",
  localIps: ["10.0.0.4"],
  localIpsAt: NOW,
  macAddresses: [],
  utcOffsetMinutes: 0,
  osFamily: "Linux",
  osVersion: "6.1.0",
  deviceManufacturer: null,
  deviceModel: null,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const Q1 = {
  periodStartDate: "2026-04-06",
  periodEndDate: "2026-07-05",
  dueDate: "2026-08-07",
  status: "fulfilled",
  receivedDate: "2026-08-01",
};
const Q3 = { periodStartDate: "2026-04-06", periodEndDate: "2027-01-05", dueDate: "2027-02-07", status: "open" };
const FINAL = { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05", dueDate: "2027-01-31", status: "open" };

/** Answers each HMRC call by its path, and records what was asked. */
function hmrc(handlers: { list?: () => Response; quarterly?: () => Response; final?: () => Response }) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init: init ?? {} });
    if (url.pathname.endsWith("/list")) {
      return (
        handlers.list?.() ??
        json({ listOfBusinesses: [{ typeOfBusiness: "self-employment", businessId: SE, tradingName: "Ada Plastering" }] })
      );
    }
    if (url.pathname.endsWith("/income-and-expenditure")) {
      return (
        handlers.quarterly?.() ??
        json({ obligations: [{ typeOfBusiness: "self-employment", businessId: SE, obligationDetails: [Q1, Q3] }] })
      );
    }
    if (url.pathname.endsWith("/crystallisation")) return handlers.final?.() ?? json({ obligations: [FINAL] });
    return json({ code: "NOT_FOUND", message: "nope" }, 404);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

async function connect(scope = "read:vat write:vat read:self-assessment write:self-assessment") {
  const url = new URL(await startHmrcConnect({ companyId, userId: adminId, now: NOW }));
  await completeHmrcConnect({
    companyId,
    userId: adminId,
    state: url.searchParams.get("state")!,
    code: "code-1",
    now: NOW,
    fetchImpl: vi.fn(async () =>
      json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 14400, scope }),
    ),
  });
  return url;
}

function sync(fetchImpl: typeof fetch) {
  return syncItsaFromHmrc({ companyId, fraud: { ...BATCH, companyId }, actorUserId: null, now: NOW, fetchImpl });
}

function setVar(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  resetServerEnvCache();
}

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
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, {
    name: "Ada Plastering",
    entityType: "sole_trader",
    nino: sealNino(NINO),
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("connecting for Income Tax", () => {
  it("asks for Income Tax as well as VAT for a sole trader", async () => {
    const url = await connect();
    expect(url.searchParams.get("scope")).toBe("read:vat write:vat read:self-assessment write:self-assessment");
  });

  it("asks a limited company for VAT only", async () => {
    await db.update(companies).set({ entityType: "limited_company" }).where(eq(companies.id, companyId));
    const url = await connect("read:vat write:vat");
    expect(url.searchParams.get("scope")).toBe("read:vat write:vat");
  });

  it("counts only the scopes HMRC says it granted, taking VAT when it doesn't say", async () => {
    const url = new URL(await startHmrcConnect({ companyId, userId: adminId, now: NOW }));
    await completeHmrcConnect({
      companyId,
      userId: adminId,
      state: url.searchParams.get("state")!,
      code: "code-1",
      now: NOW,
      fetchImpl: vi.fn(async () => json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 14400 })),
    });
    const [row] = await db
      .select({ scopes: hmrcConnections.scopes })
      .from(hmrcConnections)
      .where(eq(hmrcConnections.companyId, companyId));
    expect(row?.scopes).toBe("read:vat write:vat");
    expect(await sync(hmrc({}).fetchImpl)).toEqual({ ok: false, reason: "missing_scopes" });
  });

  it("asks for VAT only until Income Tax is switched on", async () => {
    setVar("HMRC_ITSA_ENABLED", "false");
    try {
      const url = await connect("read:vat write:vat");
      expect(url.searchParams.get("scope")).toBe("read:vat write:vat");
      expect(await sync(hmrc({}).fetchImpl)).toEqual({ ok: false, reason: "itsa_disabled" });
    } finally {
      setVar("HMRC_ITSA_ENABLED", "true");
    }
  });
});

describe("syncing Income Tax from HMRC", () => {
  it("stores the businesses, quarterly updates and final declarations, linking the only self-employment", async () => {
    await connect();
    const { fetchImpl, calls } = hmrc({});
    expect(await sync(fetchImpl)).toEqual({
      ok: true,
      businesses: 1,
      quarterly: 2,
      finalDeclarations: 1,
      needsBusinessChoice: false,
    });

    expect(calls.map((c) => c.url.pathname)).toEqual([
      `/individuals/business/details/${NINO}/list`,
      `/obligations/details/${NINO}/income-and-expenditure`,
      `/obligations/details/${NINO}/crystallisation`,
    ]);
    expect(Object.fromEntries(calls[1]!.url.searchParams)).toEqual({
      typeOfBusiness: "self-employment",
      businessId: SE,
      fromDate: "2026-06-04",
      toDate: "2027-06-05",
    });
    const accept = calls.map((c) => (c.init.headers as Record<string, string>).Accept);
    expect(accept).toEqual([
      "application/vnd.hmrc.2.0+json",
      "application/vnd.hmrc.3.0+json",
      "application/vnd.hmrc.3.0+json",
    ]);

    const stored = await getStoredItsa(companyId);
    expect(stored?.businesses).toEqual([
      { businessId: SE, typeOfBusiness: "self-employment", tradingName: "Ada Plastering", tradingType: null, linked: true },
    ]);
    expect(stored?.obligations.map((o) => [o.kind, o.dueDate, o.status, o.receivedOn])).toEqual([
      ["quarterly", "2026-08-07", "fulfilled", "2026-08-01"],
      ["final_declaration", "2027-01-31", "open", null],
      ["quarterly", "2027-02-07", "open", null],
    ]);
  });

  it("keeps the National Insurance number out of the audit log", async () => {
    await connect();
    await sync(hmrc({}).fetchImpl);
    const rows = await db.select({ meta: auditLog.meta }).from(auditLog).where(eq(auditLog.action, "hmrc.api"));
    expect(rows.map((r) => (r.meta as { path: string }).path)).toEqual([
      "/individuals/business/details/{nino}/list",
      "/obligations/details/{nino}/income-and-expenditure",
      "/obligations/details/{nino}/crystallisation",
    ]);
    expect(JSON.stringify(rows)).not.toContain(NINO);
  });

  it("replaces what was stored with what HMRC lists now", async () => {
    await connect();
    await sync(hmrc({}).fetchImpl);
    await sync(hmrc({ quarterly: () => json({ code: "NO_OBLIGATIONS_FOUND", message: "none" }, 404) }).fetchImpl);
    const stored = await getStoredItsa(companyId);
    expect(stored?.obligations.map((o) => o.kind)).toEqual(["final_declaration"]);
  });

  it("waits for the owner to choose between several self-employments", async () => {
    await connect();
    const list = () =>
      json({
        listOfBusinesses: [
          { typeOfBusiness: "self-employment", businessId: SE, tradingName: "Plastering" },
          { typeOfBusiness: "self-employment", businessId: SE2, tradingName: "Tiling" },
          { typeOfBusiness: "uk-property", businessId: "XPIS12345678903" },
        ],
      });
    const first = hmrc({ list });
    expect(await sync(first.fetchImpl)).toMatchObject({ ok: true, quarterly: 0, needsBusinessChoice: true });
    expect(first.calls.some((c) => c.url.pathname.endsWith("/income-and-expenditure"))).toBe(false);

    expect(await linkItsaBusiness(companyId, "XPIS12345678903")).toBe(false);
    expect(await linkItsaBusiness(companyId, SE2)).toBe(true);
    const second = hmrc({ list });
    expect(await sync(second.fetchImpl)).toMatchObject({ ok: true, needsBusinessChoice: false });
    const quarterlyCall = second.calls.find((c) => c.url.pathname.endsWith("/income-and-expenditure"));
    expect(quarterlyCall?.url.searchParams.get("businessId")).toBe(SE2);
    const linked = await db
      .select({ businessId: itsaBusinesses.businessId })
      .from(itsaBusinesses)
      .where(and(eq(itsaBusinesses.companyId, companyId), eq(itsaBusinesses.linked, true)));
    expect(linked).toEqual([{ businessId: SE2 }]);
  });

  it("stores nothing when the National Insurance number changes while HMRC answers", async () => {
    await connect();
    const changed = hmrc({
      final: () => {
        // An admin saves a new number between the fetches and the write.
        void saveNino(companyId, "CE 65 43 21 A");
        return json({ obligations: [FINAL] });
      },
    });
    const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const response = await changed.fetchImpl(input, init);
      // Let the save finish before the sync writes.
      await new Promise((r) => setTimeout(r, 50));
      return response;
    }) as typeof fetch;
    expect(await sync(fetchImpl)).toEqual({ ok: false, reason: "nino_changed" });
    expect(await getStoredItsa(companyId)).toBeNull();
    expect(await db.select().from(itsaBusinesses).where(eq(itsaBusinesses.companyId, companyId))).toEqual([]);
  });

  it("stores nothing when the owner picks another business while HMRC answers", async () => {
    await connect();
    const list = () =>
      json({
        listOfBusinesses: [
          { typeOfBusiness: "self-employment", businessId: SE, tradingName: "Plastering" },
          { typeOfBusiness: "self-employment", businessId: SE2, tradingName: "Tiling" },
        ],
      });
    await sync(hmrc({ list }).fetchImpl);
    expect(await linkItsaBusiness(companyId, SE)).toBe(true);

    const racing = hmrc({
      list,
      final: () => {
        // The owner picks the other business while the daily sync waits on HMRC.
        void linkItsaBusiness(companyId, SE2);
        return json({ obligations: [FINAL] });
      },
    });
    const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const response = await racing.fetchImpl(input, init);
      await new Promise((r) => setTimeout(r, 50));
      return response;
    }) as typeof fetch;
    expect(await sync(fetchImpl)).toEqual({ ok: false, reason: "business_changed" });
    const linked = await db
      .select({ businessId: itsaBusinesses.businessId })
      .from(itsaBusinesses)
      .where(and(eq(itsaBusinesses.companyId, companyId), eq(itsaBusinesses.linked, true)));
    expect(linked).toEqual([{ businessId: SE2 }]);
  });

  it("treats HMRC's not found as nothing to list", async () => {
    await connect();
    const none = () => json({ code: "MATCHING_RESOURCE_NOT_FOUND", message: "none" }, 404);
    expect(await sync(hmrc({ list: none, final: none }).fetchImpl)).toMatchObject({
      ok: true,
      businesses: 0,
      quarterly: 0,
      finalDeclarations: 0,
    });
    expect(await getStoredItsa(companyId)).toMatchObject({ businesses: [], obligations: [] });
  });

  it("explains when HMRC says the number isn't signed up", async () => {
    await connect();
    const refused = hmrc({ list: () => json({ code: "CLIENT_OR_AGENT_NOT_AUTHORISED", message: "no" }, 403) });
    const error = await sync(refused.fetchImpl).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HmrcApiError);
    expect(itsaErrorMessage(error as InstanceType<typeof HmrcApiError>)).toContain("isn't signed up");
  });

  it("needs a National Insurance number and a connection that covers Income Tax", async () => {
    expect(await sync(hmrc({}).fetchImpl)).toEqual({ ok: false, reason: "not_connected" });
    await connect("read:vat write:vat");
    expect(await sync(hmrc({}).fetchImpl)).toEqual({ ok: false, reason: "missing_scopes" });
    expect(await companiesToSyncItsa()).toEqual([]);
    await connect();
    await db.update(companies).set({ nino: null }).where(eq(companies.id, companyId));
    expect(await sync(hmrc({}).fetchImpl)).toEqual({ ok: false, reason: "no_nino" });
  });
});

describe("the National Insurance number and the in-scope check", () => {
  it("refuses a malformed number and forgets HMRC's data when it changes", async () => {
    await connect();
    await sync(hmrc({}).fetchImpl);
    expect(await saveNino(companyId, "123")).toMatchObject({ ok: false });
    expect(await saveNino(companyId, "ab 12 34 56 c")).toEqual({ ok: true, changed: false });
    expect(await saveNino(companyId, "CE 65 43 21 A")).toEqual({ ok: true, changed: true });
    const [company] = await db.select({ nino: companies.nino }).from(companies).where(eq(companies.id, companyId));
    // Sealed in the database, never the number itself.
    expect(company?.nino).not.toContain("CE654321A");
    expect(openNino(company?.nino)).toBe("CE654321A");
    expect((await getIncomeTaxSettings(companyId)).nino).toBe("CE654321A");
    expect(await getStoredItsa(companyId)).toBeNull();
    expect(await db.select().from(itsaObligations).where(eq(itsaObligations.companyId, companyId))).toEqual([]);
  });

  it("keeps the number sealed with the current key", async () => {
    const oldKey = ENV.SECRET_BOX_KEY;
    await connect();
    setVar("SECRET_BOX_KEY_PREVIOUS", oldKey);
    setVar("SECRET_BOX_KEY", Buffer.alloc(32, 9).toString("base64"));
    try {
      expect(await sync(hmrc({}).fetchImpl)).toMatchObject({ ok: true });
      const [company] = await db.select({ nino: companies.nino }).from(companies).where(eq(companies.id, companyId));
      // Readable with the new key alone, so the old one can be retired.
      setVar("SECRET_BOX_KEY_PREVIOUS", undefined);
      expect(openNino(company?.nino)).toBe(NINO);
    } finally {
      setVar("SECRET_BOX_KEY", oldKey);
      setVar("SECRET_BOX_KEY_PREVIOUS", undefined);
    }
  });

  it("forgets HMRC's data in every environment when the number changes", async () => {
    await connect();
    await sync(hmrc({}).fetchImpl);
    // The same company connected in production too, with its own synced data.
    await db.insert(hmrcConnections).values({
      companyId,
      environment: "production",
      scopes: "read:vat write:vat read:self-assessment write:self-assessment",
      accessTokenSealed: "sealed-access",
      refreshTokenSealed: "sealed-refresh",
      accessTokenExpiresAt: NOW,
      grantExpiresAt: new Date("2028-06-01T00:00:00Z"),
      itsaSyncedAt: NOW,
    });
    await db.insert(itsaObligations).values({
      companyId,
      environment: "production",
      kind: "final_declaration",
      periodStart: "2025-04-06",
      periodEnd: "2026-04-05",
      dueDate: "2027-01-31",
      status: "open",
      syncedAt: NOW,
    });
    expect(await saveNino(companyId, "CE 65 43 21 A")).toEqual({ ok: true, changed: true });
    const connections = await db
      .select({ environment: hmrcConnections.environment, itsaSyncedAt: hmrcConnections.itsaSyncedAt })
      .from(hmrcConnections)
      .where(eq(hmrcConnections.companyId, companyId));
    expect(connections.map((c) => c.itsaSyncedAt)).toEqual([null, null]);
    expect(await db.select().from(itsaObligations).where(eq(itsaObligations.companyId, companyId))).toEqual([]);
  });

  it("stores the income given and Deadlines shows the quarterly updates it implies", async () => {
    expect(await saveQualifyingIncome(companyId, { "2025-26": "abc" })).toMatchObject({ ok: false });
    expect(await saveQualifyingIncome(companyId, { "2024-25": "", "2025-26": "35,000", "2019-20": "1" })).toEqual({
      ok: true,
    });
    const [company] = await db
      .select({ income: companies.itsaQualifyingIncome })
      .from(companies)
      .where(eq(companies.id, companyId));
    expect(company?.income).toEqual({ "2025-26": 3_500_000 });

    const { deadlines, settings } = await getDeadlines(companyId, "2026-12-01");
    expect(settings.mtdIncomeTaxFrom).toBe("2027-04-06");
    expect(deadlines.filter((d) => d.kind === "itsa_quarterly").map((d) => [d.dueDate, d.source])).toEqual([
      ["2027-08-07", "calculated"],
      ["2027-11-07", "calculated"],
    ]);
  });
});

describe("Income Tax in Deadlines", () => {
  it("uses HMRC's dates once synced, and keeps received ones done", async () => {
    await connect();
    await sync(hmrc({}).fetchImpl);
    const { deadlines, itsaSyncedAt } = await getDeadlines(companyId, "2026-12-01");
    expect(itsaSyncedAt).toEqual(NOW);
    expect(
      deadlines
        .filter((d) => d.kind === "itsa_quarterly" || d.kind === "self_assessment")
        .map((d) => [d.kind, d.dueDate, d.source, d.status]),
    ).toEqual([
      ["self_assessment", "2027-01-31", "hmrc", "upcoming"],
      ["itsa_quarterly", "2027-02-07", "hmrc", "upcoming"],
    ]);

    await db
      .update(itsaObligations)
      .set({ status: "fulfilled", receivedOn: "2027-01-20" })
      .where(and(eq(itsaObligations.companyId, companyId), eq(itsaObligations.kind, "final_declaration")));
    const ctxUser = { companyId, localUserId: adminId };
    expect(await setDeadlineDone(ctxUser, "self_assessment", "2027-01-31", false)).toMatchObject({ ok: false });
    expect(await setDeadlineDone(ctxUser, "itsa_quarterly", "2027-02-07", false)).toEqual({ ok: true });
  });
});

describe("keeping companies apart", () => {
  it("never reads or changes another company's Income Tax rows", async () => {
    const other = await seedCompany(db, { name: "Bea Tiling", entityType: "sole_trader", nino: sealNino("CE654321A") });
    const otherId = other!.id;
    const OTHER_SE = "XBIS12345678901";
    await db.insert(hmrcConnections).values({
      companyId: otherId,
      environment: "sandbox",
      scopes: "read:vat write:vat read:self-assessment write:self-assessment",
      accessTokenSealed: "sealed-access",
      refreshTokenSealed: "sealed-refresh",
      accessTokenExpiresAt: NOW,
      grantExpiresAt: new Date("2028-06-01T00:00:00Z"),
      itsaSyncedAt: NOW,
    });
    await db.insert(itsaBusinesses).values({
      companyId: otherId,
      environment: "sandbox",
      businessId: OTHER_SE,
      typeOfBusiness: "self-employment",
      linked: true,
      syncedAt: NOW,
    });
    await db.insert(itsaObligations).values({
      companyId: otherId,
      environment: "sandbox",
      kind: "quarterly",
      businessId: OTHER_SE,
      periodStart: "2026-04-06",
      periodEnd: "2026-10-05",
      dueDate: "2026-11-07",
      status: "open",
      syncedAt: NOW,
    });
    const snapshot = async () => ({
      businesses: await db.select().from(itsaBusinesses).where(eq(itsaBusinesses.companyId, otherId)),
      obligations: await db.select().from(itsaObligations).where(eq(itsaObligations.companyId, otherId)),
      connections: await db
        .select({ itsaSyncedAt: hmrcConnections.itsaSyncedAt })
        .from(hmrcConnections)
        .where(eq(hmrcConnections.companyId, otherId)),
    });
    const before = await snapshot();

    await connect();
    await sync(hmrc({}).fetchImpl);
    expect(await linkItsaBusiness(companyId, OTHER_SE)).toBe(false);
    const stored = await getStoredItsa(companyId);
    expect(stored?.businesses.map((b) => b.businessId)).toEqual([SE]);
    expect(stored?.obligations.some((o) => o.businessId === OTHER_SE)).toBe(false);
    expect(await saveNino(companyId, "JK 12 34 56 D")).toEqual({ ok: true, changed: true });

    expect(await snapshot()).toEqual(before);
    expect((await getStoredItsa(otherId))?.obligations.map((o) => o.businessId)).toEqual([OTHER_SE]);
  });
});

describe("the daily Income Tax sync", () => {
  it("syncs sole traders whose connection covers Income Tax", async () => {
    await connect();
    const syncOne = vi.fn(async () => ({
      ok: true as const,
      businesses: 0,
      quarterly: 0,
      finalDeclarations: 0,
      needsBusinessChoice: false,
    }));
    expect(await syncAllItsa({ now: NOW, syncOne })).toEqual({
      companies: 1,
      synced: 1,
      skipped: 0,
      failed: 0,
      deferred: 0,
    });
    expect(syncOne).toHaveBeenCalledWith(expect.objectContaining({ companyId, actorUserId: null }));
    await db
      .update(hmrcConnections)
      .set({ scopes: "read:vat write:vat" })
      .where(eq(hmrcConnections.companyId, companyId));
    expect(await companiesToSyncItsa()).toEqual([]);
  });
});
