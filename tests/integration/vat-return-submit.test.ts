import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, expenses, hmrcConnections, taxSubmissions, users, vatObligations } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
const sent = vi.hoisted(() => ({ emails: [] as Array<{ to: string; subject: string; text?: string }> }));
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn(async (m: { to: string; subject: string; text?: string }) => {
    sent.emails.push(m);
    return { id: "email_1" };
  }),
}));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn(async () => {}) }));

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
const { submitVatReturn, VAT_DECLARATION } = await import("@/lib/vat-return/submit");
const { getVatReturn } = await import("@/lib/vat-return/queries");
const { listVatReturnSubmissions } = await import("@/lib/vat-return/history");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

const NOW = new Date("2026-12-01T10:00:00Z");
const SLUG = "2026-07-01_2026-09-30";
const PERIOD = { periodStart: "2026-07-01", periodEnd: "2026-09-30" };

const FRAUD = {
  method: "WEB_APP_VIA_SERVER" as const,
  userId: "u",
  deviceId: null,
  web: null,
  publicIp: null,
  publicPort: null,
  publicIpAt: NOW,
  multiFactor: [],
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

const RECEIPT = {
  processingDate: "2026-12-01T10:00:05.000Z",
  formBundleNumber: "123456789012",
  paymentIndicator: "DD",
  chargeRefNumber: "XM002610011594",
};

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
  sent.emails = [];
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, { name: "Filing Ltd", vatRegistered: true, vatNumber: "GB123456789" });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;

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
  await db.update(hmrcConnections).set({ vatObligationsSyncedAt: NOW });
  await db.insert(vatObligations).values({
    companyId,
    environment: "sandbox",
    periodKey: "26A3",
    ...PERIOD,
    dueDate: "2026-11-07",
    status: "open",
    syncedAt: NOW,
  });
  await db.insert(expenses).values({
    companyId,
    description: "Laptop",
    spentAt: "2026-08-10",
    amountPence: 120000,
    vatPence: 20000,
    vatRate: 20,
    taxCode: "standard",
    status: "recorded",
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function boxes() {
  const r = await getVatReturn(companyId, PERIOD);
  if (!r.ok) throw new Error(r.reason);
  return r.boxes;
}

async function submit(fetchImpl: typeof fetch, extra: { declared?: boolean } = {}) {
  return submitVatReturn({
    companyId,
    userId: adminId,
    slug: SLUG,
    declared: extra.declared ?? true,
    expectedBoxes: await boxes(),
    fraud: FRAUD,
    now: NOW,
    fetchImpl,
  });
}

describe("submitting a VAT return", () => {
  it("sends the boxes, keeps HMRC's receipt, locks the books and emails the person", async () => {
    const fetchImpl = vi.fn(async () => json(RECEIPT, 201, { "X-CorrelationId": "corr-1" }));
    const result = await submit(fetchImpl as unknown as typeof fetch);
    expect(result).toMatchObject({ ok: true, receiptId: "123456789012" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://test-api.service.hmrc.gov.uk/organisations/vat/123456789/returns");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      periodKey: "26A3",
      vatDueSales: 0,
      vatDueAcquisitions: 0,
      totalVatDue: 0,
      vatReclaimedCurrPeriod: 200,
      netVatDue: 200,
      totalValueSalesExVAT: 0,
      totalValuePurchasesExVAT: 1000,
      totalValueGoodsSuppliedExVAT: 0,
      totalAcquisitionsExVAT: 0,
      finalised: true,
    });

    const [row] = await db.select().from(taxSubmissions);
    expect(row).toMatchObject({ receiptId: "123456789012", correlationId: "corr-1", httpStatus: 201, lockedThrough: "2026-09-30" });
    const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
    expect(company!.booksLockedThrough).toBe("2026-09-30");
    const [obligation] = await db.select().from(vatObligations);
    expect(obligation).toMatchObject({ status: "fulfilled", receivedOn: "2026-12-01" });
    expect(sent.emails).toHaveLength(1);
    expect(sent.emails[0]).toMatchObject({ to: "admin@example.com" });
    expect(sent.emails[0]!.text).toContain("123456789012");
    expect(sent.emails[0]!.text).toContain("£200.00 to come back from HMRC");

    const history = await listVatReturnSubmissions(companyId, "26A3");
    expect(history[0]).toMatchObject({ outcome: "accepted", chargeRefNumber: "XM002610011594", submittedBy: "Ada" });
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "tax.submitted"));
    expect(audit).toHaveLength(1);
  });

  it("needs the declaration, and won't send figures that changed after the person checked them", async () => {
    const fetchImpl = vi.fn();
    expect(await submit(fetchImpl as unknown as typeof fetch, { declared: false })).toEqual({
      ok: false,
      error: "Confirm the declaration before submitting.",
    });
    const seen = await boxes();
    await db.insert(expenses).values({
      companyId,
      description: "Late receipt",
      spentAt: "2026-09-01",
      amountPence: 6000,
      vatPence: 1000,
      vatRate: 20,
      taxCode: "standard",
      status: "recorded",
    });
    const result = await submitVatReturn({
      companyId,
      userId: adminId,
      slug: SLUG,
      declared: true,
      expectedBoxes: seen,
      fraud: FRAUD,
      now: NOW,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("The figures changed") });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await db.select().from(taxSubmissions)).toEqual([]);
  });

  it("won't send a period still in progress, or one without HMRC's period key", async () => {
    const fetchImpl = vi.fn();
    expect(
      await submitVatReturn({
        companyId,
        userId: adminId,
        slug: "2026-10-01_2026-12-31",
        declared: true,
        expectedBoxes: await boxes(),
        fraud: FRAUD,
        now: NOW,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, error: "That VAT period wasn't found." });
    await db.update(vatObligations).set({ periodEnd: "2026-12-31", periodStart: "2026-10-01" });
    expect(
      await submitVatReturn({
        companyId,
        userId: adminId,
        slug: "2026-10-01_2026-12-31",
        declared: true,
        expectedBoxes: await boxes(),
        fraud: FRAUD,
        now: NOW,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, error: "HMRC won't take this return until the period has ended." });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("records HMRC's refusal and says what it means", async () => {
    const result = await submit(
      vi.fn(async () => json({ code: "DUPLICATE_SUBMISSION", message: "The VAT return was already submitted for the given period." }, 403)) as unknown as typeof fetch,
    );
    expect(result).toMatchObject({ ok: false, error: "HMRC already has a return for this period, so it wasn't sent again." });
    const [row] = await db.select().from(taxSubmissions);
    expect(row).toMatchObject({ receiptId: null, httpStatus: 403 });
    const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
    expect(company!.booksLockedThrough).toBeNull();
  });

  it("asks HMRC before sending again after an attempt that got no answer", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const first = await submit(down as unknown as typeof fetch);
    expect(first).toMatchObject({ ok: false, error: expect.stringContaining("couldn't confirm") });
    expect((await db.select().from(taxSubmissions))[0]).toMatchObject({ httpStatus: null });

    // HMRC did get it: Alfa finds it there and doesn't send it again.
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(RECEIPT, 201)
        : json({
            periodKey: "26A3",
            vatDueSales: 0,
            vatDueAcquisitions: 0,
            totalVatDue: 0,
            vatReclaimedCurrPeriod: 200,
            netVatDue: 200,
            totalValueSalesExVAT: 0,
            totalValuePurchasesExVAT: 1000,
            totalValueGoodsSuppliedExVAT: 0,
            totalAcquisitionsExVAT: 0,
          }),
    );
    const second = await submit(fetchImpl as unknown as typeof fetch);
    expect(second).toMatchObject({ ok: false, error: expect.stringContaining("HMRC already has this return") });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/organisations/vat/123456789/returns/26A3");
    const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
    expect(company!.booksLockedThrough).toBe("2026-09-30");
    const history = await listVatReturnSubmissions(companyId, "26A3");
    expect(history.map((h) => h.outcome).sort()).toEqual(["already_filed", "failed"]);
    const [obligation] = await db.select().from(vatObligations);
    expect(obligation!.status).toBe("fulfilled");
  });

  it("asks HMRC first after a server error, as HMRC may have processed the return anyway", async () => {
    const first = await submit(vi.fn(async () => json({ code: "SERVER_ERROR", message: "Service unavailable" }, 503)) as unknown as typeof fetch);
    expect(first).toMatchObject({ ok: false, error: expect.stringContaining("Alfa will check with HMRC") });
    expect((await db.select().from(taxSubmissions))[0]).toMatchObject({ httpStatus: 503 });

    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(RECEIPT, 201)
        : json({
            periodKey: "26A3",
            vatDueSales: 0,
            vatDueAcquisitions: 0,
            totalVatDue: 0,
            vatReclaimedCurrPeriod: 200,
            netVatDue: 200,
            totalValueSalesExVAT: 0,
            totalValuePurchasesExVAT: 1000,
            totalValueGoodsSuppliedExVAT: 0,
            totalAcquisitionsExVAT: 0,
          }),
    );
    expect(await submit(fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false, error: expect.stringContaining("HMRC already has") });
    expect(fetchImpl.mock.calls.map((c) => (c[1] as RequestInit | undefined)?.method ?? "GET")).toEqual(["GET"]);
  });

  it("sends again straight away after a refusal, which HMRC didn't process", async () => {
    await submit(vi.fn(async () => json({ code: "INVALID_REQUEST", message: "Bad" }, 400)) as unknown as typeof fetch);
    const fetchImpl = vi.fn(async () => json(RECEIPT, 201));
    expect(await submit(fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: true });
    expect(fetchImpl.mock.calls.map((c) => (c[1] as RequestInit | undefined)?.method)).toEqual(["POST"]);
  });

  it("sends it after an unanswered attempt when HMRC doesn't have it", async () => {
    await submit(
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    );
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) =>
      init?.method === "POST" ? json(RECEIPT, 201) : json({ code: "NOT_FOUND", message: "Not found" }, 404),
    );
    expect(await submit(fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("won't submit a return Alfa already has a receipt for", async () => {
    await submit(vi.fn(async () => json(RECEIPT, 201)) as unknown as typeof fetch);
    // Even if the period still showed as open, the receipt stops a second send.
    await db.update(vatObligations).set({ status: "open", receivedOn: null });
    const fetchImpl = vi.fn();
    expect(await submit(fetchImpl as unknown as typeof fetch)).toEqual({
      ok: false,
      error: "This return has already been submitted from Alfa.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks HMRC first when an earlier attempt was left pending, as after a crash mid-send", async () => {
    // A process that died after sending leaves the claim with no answer recorded.
    await db.insert(taxSubmissions).values({
      companyId,
      kind: "vat_return",
      environment: "sandbox",
      periodKey: "26A3",
      ...PERIOD,
      request: {},
      response: null,
      httpStatus: null,
      submittedByUserId: adminId,
      submittedAt: new Date(NOW.getTime() - 10 * 60_000),
    });
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) =>
      init?.method === "POST" ? json(RECEIPT, 201) : json({ code: "NOT_FOUND", message: "Not found" }, 404),
    );
    expect(await submit(fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: true });
    expect(fetchImpl.mock.calls.map((c) => (c[1] as RequestInit | undefined)?.method ?? "GET")).toEqual(["GET", "POST"]);
  });

  it("refuses while another attempt is still on its way, and sends nothing", async () => {
    await db.insert(taxSubmissions).values({
      companyId,
      kind: "vat_return",
      environment: "sandbox",
      periodKey: "26A3",
      ...PERIOD,
      request: {},
      response: null,
      httpStatus: null,
      submittedByUserId: adminId,
      submittedAt: new Date(NOW.getTime() - 20_000),
    });
    const fetchImpl = vi.fn();
    expect(await submit(fetchImpl as unknown as typeof fetch)).toEqual({
      ok: false,
      error: "This return is already on its way to HMRC. Wait a minute, then refresh the page.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await db.select().from(taxSubmissions)).toHaveLength(1);
  });

  it("keeps one row per attempt, written before sending and filled in afterwards", async () => {
    let rowsWhenSent = -1;
    const fetchImpl = vi.fn(async () => {
      rowsWhenSent = (await db.select().from(taxSubmissions)).length;
      return json(RECEIPT, 201);
    });
    await submit(fetchImpl as unknown as typeof fetch);
    expect(rowsWhenSent).toBe(1);
    const rows = await db.select().from(taxSubmissions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ receiptId: "123456789012", httpStatus: 201 });
  });

  it("treats a failure after HMRC answered as no answer, so the retry asks HMRC first", async () => {
    // HMRC took it, but reading its answer failed.
    const broken = vi.fn(async () => ({
      ok: true,
      status: 201,
      headers: new Headers(),
      text: async () => {
        throw new Error("connection reset");
      },
    }));
    const first = await submit(broken as unknown as typeof fetch);
    expect(first).toMatchObject({ ok: false, error: expect.stringContaining("couldn't confirm") });
    const [pending] = await db.select().from(taxSubmissions);
    expect(pending).toMatchObject({ httpStatus: null, response: { code: "NO_ANSWER", message: "connection reset" } });

    const fetchImpl = vi.fn(async () =>
      json({
        periodKey: "26A3",
        vatDueSales: 0,
        vatDueAcquisitions: 0,
        totalVatDue: 0,
        vatReclaimedCurrPeriod: 200,
        netVatDue: 200,
        totalValueSalesExVAT: 0,
        totalValuePurchasesExVAT: 1000,
        totalValueGoodsSuppliedExVAT: 0,
        totalAcquisitionsExVAT: 0,
      }),
    );
    expect(await submit(fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false, error: expect.stringContaining("HMRC already has") });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("says the company isn't connected, records nothing and sends nothing", async () => {
    // HMRC's 18 month grant has run out: the periods are still on file, but
    // Alfa can't get an access token, so nothing can be sent.
    await db.update(hmrcConnections).set({ grantExpiresAt: new Date(NOW.getTime() - 60_000) });
    const fetchImpl = vi.fn();
    const result = await submit(fetchImpl as unknown as typeof fetch);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/connect/i) });
    expect(result).not.toMatchObject({ error: expect.stringContaining("couldn't confirm") });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await db.select().from(taxSubmissions)).toEqual([]);
  });

  it("uses HMRC's declaration wording", () => {
    expect(VAT_DECLARATION).toContain("legal declaration that the information is true and complete");
  });
});
