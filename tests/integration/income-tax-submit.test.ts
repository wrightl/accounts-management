import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, hmrcConnections, itsaBusinesses, itsaObligations, taxSubmissions } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { TAX_YEAR, seedYearEnd } from "./year-end-fixture";

vi.mock("server-only", () => ({}));
const sendEmail = vi.hoisted(() => vi.fn(async () => ({ id: "email_1" })));
vi.mock("@/lib/email", () => ({ sendEmail }));
const reportError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/errors/report", () => ({ reportError }));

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
const { sealNino } = await import("@/lib/income-tax/settings");
const { saveCategoryMappings, getItsaPeriodSummary } = await import("@/lib/income-tax/period-summary");
const { toHmrcCumulativeBody } = await import("@/lib/income-tax/summary");
const { listQuarterlySubmissions, quarterlyPeriodKey, submitQuarterlyUpdate } = await import("@/lib/income-tax/submit");
const { getLatestCalculation, refreshItsaCalculation, triggerItsaCalculation } = await import(
  "@/lib/income-tax/calculations"
);

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let ownerId: string;

const NOW = new Date("2026-04-20T10:00:00Z");
const NINO = "AB123456C";
const SE = "XAIS12345678910";
const PERIOD = { periodStart: TAX_YEAR.from, periodEnd: TAX_YEAR.to };
const SLUG = TAX_YEAR.to;
const FRAUD = {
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

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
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
  const seeded = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "accruals" });
  companyId = seeded.companyId;
  ownerId = seeded.owner.id;
  await db.update(companies).set({ nino: sealNino(NINO) }).where(eq(companies.id, companyId));

  const url = new URL(await startHmrcConnect({ companyId, userId: ownerId, now: NOW }));
  await completeHmrcConnect({
    companyId,
    userId: ownerId,
    state: url.searchParams.get("state")!,
    code: "code-1",
    now: NOW,
    fetchImpl: vi.fn(async () =>
      json({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 14400,
        scope: "read:vat write:vat read:self-assessment write:self-assessment",
      }),
    ),
  });
  await db.update(hmrcConnections).set({ itsaSyncedAt: NOW }).where(eq(hmrcConnections.companyId, companyId));
  await db.insert(itsaBusinesses).values({
    companyId,
    environment: "sandbox",
    businessId: SE,
    typeOfBusiness: "self-employment",
    linked: true,
    syncedAt: NOW,
  });
  await db.insert(itsaObligations).values({
    companyId,
    environment: "sandbox",
    kind: "quarterly",
    businessId: SE,
    ...PERIOD,
    dueDate: "2026-05-07",
    status: "open",
    syncedAt: NOW,
  });
  // The fixture's office costs are a category Alfa asks to be checked.
  await saveCategoryMappings(companyId, ownerId, [{ category: "Office", line: "adminCosts", disallowable: false }]);
  sendEmail.mockClear();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function body() {
  const result = await getItsaPeriodSummary(companyId, PERIOD);
  if (!result.ok) throw new Error("no summary");
  return toHmrcCumulativeBody(result.summary, PERIOD);
}

function send(fetchImpl: typeof fetch, expectedBody: unknown) {
  return submitQuarterlyUpdate({ companyId, userId: ownerId, slug: SLUG, expectedBody, fraud: FRAUD, now: NOW, fetchImpl });
}

describe("sending a quarterly update", () => {
  it("puts the tax year's figures so far to HMRC and keeps the receipt", async () => {
    const expected = await body();
    const fetchImpl = vi.fn(async () => json(null, 204, { "X-CorrelationId": "corr-123" }));
    expect(await send(fetchImpl as unknown as typeof fetch, expected)).toMatchObject({ ok: true, receiptId: "corr-123" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://test-api.service.hmrc.gov.uk/individuals/business/self-employment/${NINO}/${SE}/cumulative/2025-26`,
    );
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.hmrc.5.0+json");
    expect(JSON.parse(String(init.body))).toEqual(expected);

    const [row] = await db.select().from(taxSubmissions).where(eq(taxSubmissions.companyId, companyId));
    expect(row).toMatchObject({
      kind: "itsa_quarterly",
      periodKey: quarterlyPeriodKey(SE, TAX_YEAR.to),
      receiptId: "corr-123",
      lockedThrough: null,
    });
    const [obligation] = await db
      .select({ status: itsaObligations.status, receivedOn: itsaObligations.receivedOn })
      .from(itsaObligations)
      .where(eq(itsaObligations.companyId, companyId));
    expect(obligation).toEqual({ status: "fulfilled", receivedOn: "2026-04-20" });
    // The books stay open: a later update carries any correction.
    const [company] = await db.select({ lock: companies.booksLockedThrough }).from(companies).where(eq(companies.id, companyId));
    expect(company?.lock).toBeNull();
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining("Quarterly update received") }));
    expect(await listQuarterlySubmissions(companyId, quarterlyPeriodKey(SE, TAX_YEAR.to))).toMatchObject([{ receiptId: "corr-123" }]);
    // Another self-employment's history for the same period is kept apart.
    expect(await listQuarterlySubmissions(companyId, quarterlyPeriodKey("XAIS00000000001", TAX_YEAR.to))).toEqual([]);

    // Sent once: the next attempt is refused without calling HMRC.
    const again = vi.fn();
    expect(await send(again as unknown as typeof fetch, expected)).toMatchObject({ ok: false, error: "HMRC already has this update." });
    expect(again).not.toHaveBeenCalled();
  });

  it("emails the receipt even if the sender has another company open", async () => {
    const { users } = await import("@/db/schema");
    const { seedCompany } = await import("@/lib/test/seed-company");
    const other = await seedCompany(db, { name: "Other Ltd", slug: "other-ltd" });
    await db.update(users).set({ companyId: other!.id }).where(eq(users.id, ownerId));
    const fetchImpl = vi.fn(async () => json(null, 204, { "X-CorrelationId": "corr-5" }));
    expect(await send(fetchImpl as unknown as typeof fetch, await body())).toMatchObject({ ok: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("reports HMRC refusing the calculation after an update, without failing the update", async () => {
    const fetchImpl = vi.fn(async (_url: URL, init?: RequestInit) =>
      init?.method === "POST"
        ? json({ code: "RULE_NO_INCOME_SUBMISSIONS_EXIST", message: "no" }, 403)
        : json(null, 204, { "X-CorrelationId": "corr-7" }),
    );
    reportError.mockClear();
    expect(await send(fetchImpl as unknown as typeof fetch, await body())).toMatchObject({ ok: true, receiptId: "corr-7" });
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "income_tax.calculation_trigger",
        error: expect.objectContaining({ message: expect.stringContaining("RULE_NO_INCOME_SUBMISSIONS_EXIST") }),
      }),
    );
  });

  it("refuses when the figures changed since they were checked", async () => {
    const fetchImpl = vi.fn();
    const result = await send(fetchImpl as unknown as typeof fetch, { ...(await body()), periodIncome: { turnover: 1 } });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("waits until flagged categories are confirmed", async () => {
    await db.update(companies).set({ booksLockedThrough: null }).where(eq(companies.id, companyId));
    const { expenses, itsaCategoryMappings } = await import("@/db/schema");
    await db.delete(itsaCategoryMappings).where(eq(itsaCategoryMappings.companyId, companyId));
    await db.insert(expenses).values({ companyId, description: "Odds and ends", category: "Other", spentAt: TAX_YEAR.from, amountPence: 1_000 });
    const result = await send(vi.fn() as unknown as typeof fetch, await body());
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Other") });
  });

  it("records HMRC's refusal and explains it", async () => {
    const fetchImpl = vi.fn(async () =>
      json({ code: "RULE_SUBMISSION_END_DATE_CANNOT_MOVE_BACKWARDS", message: "no" }, 400, { "X-CorrelationId": "c-9" }),
    );
    expect(await send(fetchImpl as unknown as typeof fetch, await body())).toMatchObject({
      ok: false,
      error: expect.stringContaining("later update"),
    });
    expect(await listQuarterlySubmissions(companyId, quarterlyPeriodKey(SE, TAX_YEAR.to))).toMatchObject([
      { receiptId: null, httpStatus: 400, code: "RULE_SUBMISSION_END_DATE_CANNOT_MOVE_BACKWARDS" },
    ]);
  });

  it("asks HMRC first after an unanswered attempt, and doesn't send again when HMRC has it", async () => {
    const expected = await body();
    const down = vi.fn(async () => json({ code: "SERVER_ERROR", message: "down" }, 503));
    expect(await send(down as unknown as typeof fetch, expected)).toMatchObject({ ok: false });

    const calls: Array<{ method: string }> = [];
    const answer = vi.fn(async (_url: URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET" });
      return json({ periodDates: { periodStartDate: TAX_YEAR.from, periodEndDate: TAX_YEAR.to } });
    });
    expect(await send(answer as unknown as typeof fetch, expected)).toMatchObject({
      ok: false,
      error: expect.stringContaining("already has this update"),
    });
    expect(calls).toEqual([{ method: "GET" }]);
    const [obligation] = await db
      .select({ status: itsaObligations.status })
      .from(itsaObligations)
      .where(and(eq(itsaObligations.companyId, companyId), eq(itsaObligations.kind, "quarterly")));
    expect(obligation?.status).toBe("fulfilled");
  });

  it("sends after an unanswered attempt when HMRC doesn't have it", async () => {
    const expected = await body();
    await send(vi.fn(async () => json({ code: "SERVER_ERROR", message: "down" }, 500)) as unknown as typeof fetch, expected);
    const methods: string[] = [];
    const fetchImpl = vi.fn(async (_url: URL, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      if (init?.method === "PUT") return json(null, 204, { "X-CorrelationId": "corr-2" });
      if (init?.method === "POST") return json({ calculationId: "calc-1" }, 202);
      return json({ code: "MATCHING_RESOURCE_NOT_FOUND", message: "none" }, 404);
    });
    expect(await send(fetchImpl as unknown as typeof fetch, expected)).toMatchObject({ ok: true, receiptId: "corr-2" });
    // Asked HMRC first, sent, then asked for a tax calculation on the new figures.
    expect(methods).toEqual(["GET", "PUT", "POST"]);
    expect(await getLatestCalculation(companyId)).toMatchObject({ calculationId: "calc-1", taxYear: "2025-26", summary: null });
  });

  it("needs HMRC's periods for the business", async () => {
    await db.delete(itsaObligations).where(eq(itsaObligations.companyId, companyId));
    const result = await send(vi.fn() as unknown as typeof fetch, await body());
    expect(result).toMatchObject({ ok: false });
  });
});

describe("HMRC's tax calculation", () => {
  const CALC = {
    metadata: { calculationId: "calc-9", taxYear: "2025-26", calculationType: "in-year", calculationTimestamp: "2026-04-20T10:00:06Z" },
    calculation: {
      businessProfitAndLoss: [{ incomeSourceType: "self-employment", taxableProfit: 513.0 }],
      taxCalculation: { incomeTax: { totalIncomeTaxDue: 0 }, nics: {}, totalIncomeTaxAndNicsDue: 0 },
    },
    messages: {},
  };

  it("asks HMRC, waits, then fetches and keeps the figures", async () => {
    const trigger = vi.fn(async () => json({ calculationId: "calc-9" }, 202));
    expect(
      await triggerItsaCalculation({
        companyId,
        userId: ownerId,
        taxYear: "2025-26",
        type: "in-year",
        fraud: FRAUD,
        now: NOW,
        fetchImpl: trigger as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, calculationId: "calc-9" });
    const [url, init] = trigger.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://test-api.service.hmrc.gov.uk/individuals/calculations/${NINO}/self-assessment/2025-26/trigger/in-year`,
    );
    expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.hmrc.8.0+json");

    // Within HMRC's five seconds nothing is asked.
    const early = vi.fn();
    const refresh = (fetchImpl: unknown, now: Date) =>
      refreshItsaCalculation({ companyId, userId: ownerId, calculationId: "calc-9", fraud: FRAUD, now, fetchImpl: fetchImpl as typeof fetch });
    expect(await refresh(early, new Date(NOW.getTime() + 2_000))).toEqual({ status: "pending" });
    expect(early).not.toHaveBeenCalled();

    // Not ready yet: HMRC answers not found.
    const later = new Date(NOW.getTime() + 6_000);
    expect(await refresh(vi.fn(async () => json({ code: "MATCHING_RESOURCE_NOT_FOUND", message: "no" }, 404)), later)).toEqual({
      status: "pending",
    });

    const ready = vi.fn(async () => json(CALC));
    expect(await refresh(ready, later)).toMatchObject({ status: "ready", summary: { taxableProfitPence: 51_300 } });
    expect(await getLatestCalculation(companyId)).toMatchObject({ calculationId: "calc-9", summary: { totalDuePence: 0 } });
    // Kept: asking again doesn't call HMRC.
    const again = vi.fn();
    expect(await refresh(again, later)).toMatchObject({ status: "ready" });
    expect(again).not.toHaveBeenCalled();
  });

  it("explains why HMRC won't work one out", async () => {
    const refused = vi.fn(async () => json({ code: "RULE_NO_INCOME_SUBMISSIONS_EXIST", message: "no" }, 403));
    expect(
      await triggerItsaCalculation({
        companyId,
        userId: ownerId,
        taxYear: "2025-26",
        type: "in-year",
        fraud: FRAUD,
        now: NOW,
        fetchImpl: refused as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("Send a quarterly update first") });
    expect(await getLatestCalculation(companyId)).toBeNull();
  });
});
