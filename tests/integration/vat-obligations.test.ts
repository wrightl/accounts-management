import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, hmrcConnections, users, vatObligations } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const session = vi.hoisted(() => ({ companyId: "", localUserId: "" }));
// The action's permission and company checks are covered elsewhere; run it as the admin.
vi.mock("@/lib/mutate", () => ({
  mutate: vi.fn(async (_perm: string, fn: (ctx: { companyId: string; localUserId: string }) => unknown) =>
    fn({ companyId: session.companyId, localUserId: session.localUserId }),
  ),
}));
vi.mock("@/lib/hmrc/request-context", () => ({
  hmrcClientContext: vi.fn(async () => ({ ...BATCH_FOR_MOCK, method: "WEB_APP_VIA_SERVER", web: null, publicIp: null, publicPort: null, publicIpAt: new Date(), multiFactor: [], userId: null })),
  hmrcBatchContext: vi.fn(({ companyId }: { companyId: string }) => ({ ...BATCH_FOR_MOCK, companyId })),
}));
const BATCH_FOR_MOCK = vi.hoisted(() => ({
  method: "BATCH_PROCESS_DIRECT" as const,
  userId: null,
  companyId: "",
  osUser: "test",
  deviceId: "beec798b-b366-47fa-b1f8-92cede14a1ce",
  localIps: [],
  localIpsAt: new Date(),
  macAddresses: [],
  utcOffsetMinutes: 0,
  osFamily: "Linux",
  osVersion: "6.1.0",
  deviceManufacturer: null,
  deviceModel: null,
}));

const ENV = {
  HMRC_CLIENT_ID: "client-id",
  HMRC_CLIENT_SECRET: "client-secret",
  HMRC_ENV: "sandbox",
  HMRC_CONNECT_ENABLED: "true",
  SECRET_BOX_KEY: Buffer.alloc(32, 7).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { completeHmrcConnect, startHmrcConnect } = await import("@/lib/hmrc/connections");
const { HmrcApiError } = await import("@/lib/hmrc/client");
const { getStoredVatObligations, syncVatObligations, vrnFromVatNumber, companiesToSyncVatObligations } =
  await import("@/lib/hmrc/vat-obligations");
const { getDeadlines } = await import("@/lib/deadlines/queries");
const { setDeadlineDone } = await import("@/lib/deadlines/filings");
const { syncAllVatObligations } = await import("@/lib/hmrc/vat-obligations-cron");
const { syncVatObligationsAction } = await import("@/actions/hmrc");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

const NOW = new Date("2026-12-01T10:00:00Z");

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

const Q3 = { periodKey: "26A3", start: "2026-07-01", end: "2026-09-30", due: "2026-11-07", status: "F", received: "2026-11-02" };
const Q4 = { periodKey: "26A4", start: "2026-10-01", end: "2026-12-31", due: "2027-02-07", status: "O" };

async function connect() {
  const url = new URL(await startHmrcConnect({ companyId, userId: adminId, now: NOW }));
  await completeHmrcConnect({
    companyId,
    userId: adminId,
    state: url.searchParams.get("state")!,
    code: "code-1",
    now: NOW,
    fetchImpl: vi.fn(async () =>
      json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 14400, scope: "read:vat write:vat" }),
    ),
  });
}

function sync(fetchImpl: typeof fetch, extra: { testScenario?: string; now?: Date } = {}) {
  return syncVatObligations({
    companyId,
    fraud: { ...BATCH, companyId },
    actorUserId: null,
    now: extra.now ?? NOW,
    fetchImpl,
    testScenario: extra.testScenario,
  });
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
    name: "Filing Ltd",
    vatRegistered: true,
    vatNumber: "GB123456789",
    vatQuarterEndMonth: 3,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;
  session.companyId = companyId;
  session.localUserId = adminId;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("vrnFromVatNumber", () => {
  it("takes the 9 digits HMRC's APIs use", () => {
    expect(vrnFromVatNumber("GB123456789")).toBe("123456789");
    expect(vrnFromVatNumber("gb 123 4567 89")).toBe("123456789");
    expect(vrnFromVatNumber("GB123456789001")).toBe("123456789");
    expect(vrnFromVatNumber("GBGD001")).toBeNull();
    expect(vrnFromVatNumber(null)).toBeNull();
  });
});

describe("syncing VAT obligations", () => {
  it("asks HMRC for the company's obligations and stores them", async () => {
    await connect();
    const fetchImpl = vi.fn(async () => json({ obligations: [Q3, Q4] }));
    const result = await sync(fetchImpl as unknown as typeof fetch, { testScenario: "QUARTERLY_ONE_MET" });
    expect(result).toEqual({ ok: true, count: 2, from: "2026-02-04", to: "2027-02-04" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      "https://test-api.service.hmrc.gov.uk/organisations/vat/123456789/obligations?from=2026-02-04&to=2027-02-04",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer access-1");
    expect(headers["Gov-Test-Scenario"]).toBe("QUARTERLY_ONE_MET");
    expect(headers["Gov-Client-Connection-Method"]).toBe("BATCH_PROCESS_DIRECT");

    const rows = await db.select().from(vatObligations).orderBy(vatObligations.dueDate);
    expect(rows.map((r) => [r.periodKey, r.status, r.dueDate, r.receivedOn])).toEqual([
      ["26A3", "fulfilled", "2026-11-07", "2026-11-02"],
      ["26A4", "open", "2027-02-07", null],
    ]);
    const [connection] = await db.select().from(hmrcConnections);
    expect(connection!.vatObligationsSyncedAt?.toISOString()).toBe(NOW.toISOString());
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "hmrc.api"));
    expect(audits).toHaveLength(1);
  });

  it("updates periods HMRC changes and drops ones it no longer lists", async () => {
    await connect();
    await sync(vi.fn(async () => json({ obligations: [Q3, Q4] })) as unknown as typeof fetch);
    const later = new Date("2026-12-02T10:00:00Z");
    // A day later the access token has run out, so Alfa refreshes it first.
    const fetchImpl = vi.fn(async (url: URL | string) =>
      String(url).includes("/oauth/token")
        ? json({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 14400, scope: "read:vat write:vat" })
        : json({ obligations: [{ ...Q4, status: "F", received: "2026-12-02" }] }),
    );
    await sync(fetchImpl as unknown as typeof fetch, { now: later });
    const rows = await db.select().from(vatObligations);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ periodKey: "26A4", status: "fulfilled", receivedOn: "2026-12-02" });
  });

  it("treats HMRC's NOT_FOUND as no obligations", async () => {
    await connect();
    const result = await sync(
      vi.fn(async () => json({ code: "NOT_FOUND", message: "The requested resource could not be found" }, 404)) as unknown as typeof fetch,
    );
    expect(result).toMatchObject({ ok: true, count: 0 });
    expect(await getStoredVatObligations(companyId)).toEqual({ obligations: [], syncedAt: NOW });
  });

  it("passes other HMRC errors on and stores nothing", async () => {
    await connect();
    await expect(
      sync(vi.fn(async () => json({ code: "INVALID_VRN", message: "Invalid VRN" }, 400)) as unknown as typeof fetch),
    ).rejects.toBeInstanceOf(HmrcApiError);
    expect(await getStoredVatObligations(companyId)).toBeNull();
  });

  it("refuses a response it can't read", async () => {
    await connect();
    await expect(
      sync(vi.fn(async () => json({ obligations: [{ periodKey: "26A4" }] })) as unknown as typeof fetch),
    ).rejects.toMatchObject({ code: "UNREADABLE_RESPONSE" });
  });

  it("needs a VAT registered company with a VAT number", async () => {
    await connect();
    const fetchImpl = vi.fn();
    await db.update(companies).set({ vatNumber: null }).where(eq(companies.id, companyId));
    expect(await sync(fetchImpl as unknown as typeof fetch)).toEqual({ ok: false, reason: "no_vat_number" });
    await db.update(companies).set({ vatRegistered: false }).where(eq(companies.id, companyId));
    expect(await sync(fetchImpl as unknown as typeof fetch)).toEqual({ ok: false, reason: "not_vat_registered" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lists connected VAT registered companies for the daily sync", async () => {
    expect(await companiesToSyncVatObligations()).toEqual([]);
    await connect();
    expect(await companiesToSyncVatObligations()).toEqual([companyId]);
  });
});

describe("Deadlines with HMRC's VAT periods", () => {
  it("works out quarters until a sync has run, then uses HMRC's", async () => {
    await connect();
    const before = await getDeadlines(companyId, "2026-12-01");
    const calculated = before.deadlines.filter((d) => d.kind === "vat_return");
    expect(calculated.every((d) => d.source === "calculated")).toBe(true);
    expect(before.vatObligationsSyncedAt).toBeNull();

    await sync(vi.fn(async () => json({ obligations: [Q3, Q4] })) as unknown as typeof fetch);
    const after = await getDeadlines(companyId, "2026-12-01");
    const vat = after.deadlines.filter((d) => d.kind === "vat_return");
    expect(vat.map((d) => [d.dueDate, d.source, d.status, d.filedWithHmrc, d.filedOn])).toEqual([
      ["2026-11-07", "hmrc", "done", true, "2026-11-02"],
      ["2027-02-07", "hmrc", "upcoming", false, null],
    ]);
    expect(vat[1]!.period).toBe("1 October 2026 to 31 December 2026");
    expect(after.vatObligationsSyncedAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("goes back to working them out once the company disconnects", async () => {
    await connect();
    await sync(vi.fn(async () => json({ obligations: [Q3, Q4] })) as unknown as typeof fetch);
    await db.update(hmrcConnections).set({ revokedAt: NOW, accessTokenSealed: null, refreshTokenSealed: null });
    const { deadlines } = await getDeadlines(companyId, "2026-12-01");
    expect(deadlines.filter((d) => d.kind === "vat_return").every((d) => d.source === "calculated")).toBe(true);
  });
});

describe("marking HMRC's VAT returns", () => {
  it("won't put a return HMRC has received back on the list", async () => {
    await connect();
    await sync(vi.fn(async () => json({ obligations: [Q3, Q4] })) as unknown as typeof fetch);
    const ctx = { companyId, localUserId: adminId };
    expect(await setDeadlineDone(ctx, "vat_return", "2026-11-07", false)).toEqual({
      ok: false,
      error: "HMRC has received this VAT return, so it stays done.",
    });
    // An open one can still be marked and unmarked by hand.
    expect(await setDeadlineDone(ctx, "vat_return", "2027-02-07", true)).toEqual({ ok: true });
    expect(await setDeadlineDone(ctx, "vat_return", "2027-02-07", false)).toEqual({ ok: true });
  });
});

describe("Check with HMRC now", () => {
  // The action reads the real clock, so pin it to NOW: otherwise the token
  // connect() stores (valid for four hours from NOW) looks expired once the
  // real time passes that, and the action tries to refresh it.
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("syncs as the person who asked", async () => {
    await connect();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL | string) =>
        String(url).includes("/obligations") ? json({ obligations: [Q4] }) : json({ code: "NOT_FOUND" }, 404),
      ),
    );
    try {
      expect(await syncVatObligationsAction()).toEqual({ ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
    expect((await getStoredVatObligations(companyId))?.obligations.map((o) => o.periodKey)).toEqual(["26A4"]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "hmrc.api"));
    expect(audit!.actorUserId).toBe(adminId);
  });

  it("explains what is missing rather than calling HMRC", async () => {
    await connect();
    await db.update(companies).set({ vatNumber: null }).where(eq(companies.id, companyId));
    expect(await syncVatObligationsAction()).toEqual({ ok: false, error: "Add the company's VAT number in Settings first." });
  });

  it("says so when the company isn't connected", async () => {
    expect(await syncVatObligationsAction()).toMatchObject({ ok: false, error: expect.stringContaining("isn't connected to HMRC") });
  });

  it("passes on what HMRC said", async () => {
    await connect();
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: "INVALID_VRN", message: "Invalid VRN" }, 400)));
    try {
      expect(await syncVatObligationsAction()).toEqual({ ok: false, error: "HMRC said: Invalid VRN" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the daily sync", () => {
  async function connectCompanies(n: number) {
    const ids: string[] = [companyId];
    await connect();
    for (let i = 1; i < n; i++) {
      const c = await seedCompany(db, { name: `Co ${i}`, vatRegistered: true, vatNumber: "GB123456789" });
      await db.insert(hmrcConnections).values({
        companyId: c!.id,
        environment: "sandbox",
        scopes: "read:vat write:vat",
        accessTokenSealed: "sealed",
        refreshTokenSealed: "sealed",
        accessTokenExpiresAt: NOW,
        grantExpiresAt: new Date("2028-06-01T00:00:00Z"),
      });
      ids.push(c!.id);
    }
    return ids;
  }

  it("syncs a few companies at a time as scheduled work", async () => {
    await connectCompanies(6);
    let running = 0;
    let most = 0;
    const seen: string[] = [];
    const syncOne = vi.fn(async (p: { companyId: string; fraud: { method: string } }) => {
      running++;
      most = Math.max(most, running);
      seen.push(p.fraud.method);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { ok: true as const, count: 0, from: "", to: "" };
    });
    const result = await syncAllVatObligations({ now: NOW, concurrency: 2, syncOne: syncOne as never });
    expect(result).toEqual({ companies: 6, synced: 6, skipped: 0, failed: 0, deferred: 0 });
    expect(most).toBe(2);
    expect(new Set(seen)).toEqual(new Set(["BATCH_PROCESS_DIRECT"]));
  });

  it("stops starting companies once its time is up, and counts a failure without stopping", async () => {
    await connectCompanies(5);
    let t = 0;
    let calls = 0;
    // Each company takes 40ms on the test clock; the second one fails.
    const syncOne = vi.fn(async () => {
      t += 40;
      if (++calls === 2) throw new Error("HMRC down");
      return { ok: true as const, count: 0, from: "", to: "" };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await syncAllVatObligations({ now: NOW, concurrency: 1, budgetMs: 100, clock: () => t, syncOne: syncOne as never });
      expect(result).toEqual({ companies: 5, synced: 2, skipped: 0, failed: 1, deferred: 2 });
    } finally {
      warn.mockRestore();
    }
  });
});
