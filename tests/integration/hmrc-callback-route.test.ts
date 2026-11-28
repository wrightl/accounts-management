import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, hmrcConnections, users, vatObligations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ user: null as null | Record<string, unknown> }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn(async () => auth.user) }));
const reported = vi.hoisted(() => ({ errors: [] as unknown[] }));
vi.mock("@/lib/errors/report", () => ({
  reportError: vi.fn(async (params: { source: string }) => {
    reported.errors.push(params.source);
  }),
}));
// Reading the browser's details needs a real request; any fixed context will do here.
vi.mock("@/lib/hmrc/request-context", () => ({
  hmrcClientContext: vi.fn(async (userId: string | null) => ({
    method: "WEB_APP_VIA_SERVER",
    userId,
    deviceId: null,
    web: null,
    publicIp: null,
    publicPort: null,
    publicIpAt: new Date(),
    multiFactor: [],
  })),
}));

const ENV = {
  HMRC_CLIENT_ID: "client-id",
  HMRC_CLIENT_SECRET: "client-secret",
  HMRC_ENV: "sandbox",
  HMRC_CONNECT_ENABLED: "true",
  SECRET_BOX_KEY: Buffer.alloc(32, 9).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { GET } = await import("@/app/api/hmrc/callback/route");
const { startHmrcConnect } = await import("@/lib/hmrc/connections");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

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
  const company = await seedCompany(db, { name: "Filing Ltd" });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;
  auth.user = { role: "admin", companyId, localUserId: adminId };
  reported.errors = [];
});

afterEach(async () => {
  vi.unstubAllGlobals();
  setTestDb(null);
  await ctx.client.close();
});

async function callback(query: string) {
  const response = await GET(new NextRequest(`https://alfa.example/api/hmrc/callback?${query}`));
  return { status: response.status, location: response.headers.get("location") };
}

describe("the HMRC callback", () => {
  it("sends someone signed out to sign in", async () => {
    auth.user = null;
    expect(await callback("code=c&state=s")).toEqual({ status: 303, location: "https://alfa.example/sign-in" });
  });

  it("refuses anyone who isn't an admin", async () => {
    auth.user = { role: "user", companyId, localUserId: adminId };
    expect((await callback("code=c&state=s")).location).toBe("https://alfa.example/settings/hmrc?hmrc=forbidden");
  });

  it("says when the admin chose not to grant access", async () => {
    expect((await callback("error=access_denied&state=s")).location).toBe("https://alfa.example/settings/hmrc?hmrc=denied");
  });

  it("refuses a state it didn't issue", async () => {
    expect((await callback("code=c&state=made-up")).location).toBe("https://alfa.example/settings/hmrc?hmrc=expired");
    expect(await db.select().from(hmrcConnections)).toEqual([]);
  });

  it("connects with a state it issued", async () => {
    const url = new URL(await startHmrcConnect({ companyId, userId: adminId }));
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 14400 }), { status: 200 }),
      ),
    );
    const result = await callback(`code=c&state=${encodeURIComponent(url.searchParams.get("state")!)}`);
    expect(result.location).toBe("https://alfa.example/settings/hmrc?hmrc=connected");
    expect(await db.select().from(hmrcConnections)).toHaveLength(1);
  });

  it("fetches the VAT periods, and what's owed and paid, straight after connecting a VAT registered company", async () => {
    await db.update(companies).set({ vatRegistered: true, vatNumber: "GB123456789" }).where(eq(companies.id, companyId));
    const url = new URL(await startHmrcConnect({ companyId, userId: adminId }));
    const fetchImpl = vi.fn(async (input: URL | string) =>
      String(input).includes("/oauth/token")
        ? new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 14400 }), { status: 200 })
        : String(input).includes("/obligations")
          ? new Response(
              JSON.stringify({
                obligations: [{ periodKey: "26A4", start: "2026-10-01", end: "2026-12-31", due: "2027-02-07", status: "O" }],
              }),
              { status: 200 },
            )
          : new Response(JSON.stringify({ code: "NOT_FOUND", message: "None" }), { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const result = await callback(`code=c&state=${encodeURIComponent(url.searchParams.get("state")!)}`);
    expect(result.location).toBe("https://alfa.example/settings/hmrc?hmrc=connected");
    expect(String(fetchImpl.mock.calls[1]![0])).toContain("/organisations/vat/123456789/obligations");
    expect(String(fetchImpl.mock.calls[2]![0])).toContain("/organisations/vat/123456789/liabilities");
    expect(String(fetchImpl.mock.calls[3]![0])).toContain("/organisations/vat/123456789/payments");
    const rows = await db.select().from(vatObligations);
    expect(rows.map((r) => [r.periodKey, r.status])).toEqual([["26A4", "open"]]);
    expect(reported.errors).toEqual([]);
  });

  it("still reports connected when the VAT periods can't be fetched", async () => {
    await db.update(companies).set({ vatRegistered: true, vatNumber: "GB123456789" }).where(eq(companies.id, companyId));
    const url = new URL(await startHmrcConnect({ companyId, userId: adminId }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string) =>
        String(input).includes("/oauth/token")
          ? new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 14400 }), { status: 200 })
          : new Response(JSON.stringify({ code: "SERVER_ERROR", message: "Down" }), { status: 500 }),
      ),
    );
    const result = await callback(`code=c&state=${encodeURIComponent(url.searchParams.get("state")!)}`);
    expect(result.location).toBe("https://alfa.example/settings/hmrc?hmrc=connected");
    expect(await db.select().from(hmrcConnections)).toHaveLength(1);
    expect(reported.errors).toEqual(["hmrc.vat_obligations"]);
  });

  it("is unavailable until the server is set up", async () => {
    process.env.HMRC_CONNECT_ENABLED = "false";
    resetServerEnvCache();
    try {
      expect((await callback("code=c&state=s")).location).toBe("https://alfa.example/settings/hmrc?hmrc=unavailable");
    } finally {
      process.env.HMRC_CONNECT_ENABLED = "true";
      resetServerEnvCache();
    }
  });
});
