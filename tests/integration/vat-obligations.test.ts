import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, hmrcConnections, users, vatObligations } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));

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
