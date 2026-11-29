import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  companies,
  hmrcConnections,
  itsaBusinesses,
  itsaCalculations,
  itsaLosses,
  itsaObligations,
  taxSubmissions,
} from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { TAX_YEAR, seedYearEnd } from "./year-end-fixture";

vi.mock("server-only", () => ({}));
const sendEmail = vi.hoisted(() => vi.fn(async () => ({ id: "email_1" })));
vi.mock("@/lib/email", () => ({ sendEmail }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn(async () => undefined) }));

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
const {
  addBroughtForwardLoss,
  annualSummaryBody,
  finalDeclarationBlockers,
  getAnnualSubmission,
  getFinalDeclarationReadiness,
  makeFinalDeclaration,
  saveAnnualFigures,
  sendAnnualSummary,
} = await import("@/lib/income-tax/year-end");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let ownerId: string;

const NOW = new Date("2026-05-20T10:00:00Z");
const YEAR = "2025-26";
const NINO = "AB123456C";
const SE = "XAIS12345678910";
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
  const seeded = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "cash" });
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
  const quarter = (periodEnd: string, dueDate: string) => ({
    companyId,
    environment: "sandbox" as const,
    kind: "quarterly" as const,
    businessId: SE,
    periodStart: "2025-04-06",
    periodEnd,
    dueDate,
    status: "fulfilled" as const,
    receivedOn: dueDate,
    syncedAt: NOW,
  });
  await db.insert(itsaObligations).values([
    quarter("2025-07-05", "2025-08-07"),
    quarter("2025-10-05", "2025-11-07"),
    quarter("2026-01-05", "2026-02-07"),
    quarter("2026-04-05", "2026-05-07"),
    {
      companyId,
      environment: "sandbox",
      kind: "final_declaration",
      businessId: null,
      periodStart: "2025-04-06",
      periodEnd: "2026-04-05",
      dueDate: "2027-01-31",
      status: "open",
      syncedAt: NOW,
    },
  ]);
  sendEmail.mockClear();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function finalCalculation(errors: string[] = []) {
  await db.insert(itsaCalculations).values({
    companyId,
    environment: "sandbox",
    taxYear: YEAR,
    calculationId: "calc-final",
    calculationType: "intent-to-finalise",
    triggeredAt: NOW,
    retrievedAt: NOW,
    summary: { calculationId: "calc-final", taxYear: YEAR, totalDuePence: 150_000, errors, warnings: [] },
  });
}

function declare(fetchImpl: unknown, over: Partial<Parameters<typeof makeFinalDeclaration>[0]> = {}) {
  return makeFinalDeclaration({
    companyId,
    userId: ownerId,
    taxYear: YEAR,
    calculationId: "calc-final",
    declared: true,
    otherIncomeConfirmed: true,
    fraud: FRAUD,
    now: NOW,
    fetchImpl: fetchImpl as typeof fetch,
    ...over,
  });
}

describe("year-end adjustments and allowances", () => {
  it("are saved in pence, sent to HMRC in pounds, and need sending again after a change", async () => {
    expect(await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "lots" }, false)).toMatchObject({ ok: false });
    expect(await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "100" }, true)).toMatchObject({ ok: false });
    expect(
      await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1,200", goodsAndServicesOwnUse: "50.50", made_up: "9" }, false),
    ).toEqual({ ok: true });
    const stored = await getAnnualSubmission(companyId, YEAR);
    expect(stored).toMatchObject({ figures: { annualInvestmentAllowance: 120_000, goodsAndServicesOwnUse: 5_050 }, sentAt: null });
    expect(annualSummaryBody(stored!.figures)).toEqual({
      adjustments: { goodsAndServicesOwnUse: 50.5 },
      allowances: { annualInvestmentAllowance: 1200 },
    });

    const fetchImpl = vi.fn(async () => json(null, 204, { "X-CorrelationId": "annual-1" }));
    expect(await sendAnnualSummary({ companyId, userId: ownerId, taxYear: YEAR, fraud: FRAUD, now: NOW, fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/self-employment/${NINO}/${SE}/annual/${YEAR}`);
    expect(init.method).toBe("PUT");
    expect((await getAnnualSubmission(companyId, YEAR))?.sentCorrelationId).toBe("annual-1");
    expect((await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20")).annual).toBe("sent");

    await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1,300" }, false);
    expect((await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20")).annual).toBe("changed");
  });

  it("can be confirmed as none, which sends nothing", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    expect((await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20")).annual).toBe("nothing_to_add");
    const fetchImpl = vi.fn();
    expect(await sendAnnualSummary({ companyId, userId: ownerId, taxYear: YEAR, fraud: FRAUD, now: NOW, fetchImpl: fetchImpl as unknown as typeof fetch })).toMatchObject({ ok: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("keeping HMRC's year-end figures in step", () => {
  const send = (fetchImpl: unknown) =>
    sendAnnualSummary({ companyId, userId: ownerId, taxYear: YEAR, fraud: FRAUD, now: NOW, fetchImpl: fetchImpl as typeof fetch });

  it("clears figures already sent when the owner then says there are none", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1,200" }, false);
    await send(vi.fn(async () => json(null, 204)));
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    const readiness = await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20");
    expect(readiness.annual).toBe("needs_clearing");
    expect(finalDeclarationBlockers(readiness)).toContainEqual(expect.stringContaining("still has the year-end figures"));

    const clear = vi.fn(async () => json(null, 204));
    expect(await send(clear)).toEqual({ ok: true });
    const [url, init] = clear.mock.calls[0] as unknown as [URL, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(url.pathname).toBe(`/individuals/business/self-employment/${NINO}/${SE}/annual/${YEAR}`);
    expect((await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20")).annual).toBe("nothing_to_add");
  });

  it("doesn't mark figures saved during the send as sent", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1,200" }, false);
    const racing = vi.fn(async () => {
      // Someone saves new figures while HMRC is answering.
      await new Promise((r) => setTimeout(r, 5));
      await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "9,999" }, false);
      return json(null, 204);
    });
    expect(await send(racing)).toMatchObject({ ok: false, error: expect.stringContaining("changed while") });
    expect(await getAnnualSubmission(companyId, YEAR)).toMatchObject({
      figures: { annualInvestmentAllowance: 999_900 },
      sentAt: null,
      hmrcHasFigures: true,
    });
    expect((await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20")).annual).toBe("changed");
  });

  it("asks for a new final calculation when year-end figures go to HMRC after it", async () => {
    await db.insert(itsaCalculations).values({
      companyId,
      environment: "sandbox",
      taxYear: YEAR,
      calculationId: "calc-early",
      calculationType: "intent-to-finalise",
      triggeredAt: new Date(NOW.getTime() - 60 * 60_000),
      retrievedAt: NOW,
      summary: { calculationId: "calc-early", taxYear: YEAR, errors: [], warnings: [] },
    });
    await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1,200" }, false);
    await send(vi.fn(async () => json(null, 204)));
    const readiness = await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20");
    expect(readiness.calculationOutOfDate).toBe(true);
    expect(finalDeclarationBlockers(readiness)).toContainEqual(expect.stringContaining("Ask HMRC for a new final calculation"));
    expect(await declare(vi.fn(), { calculationId: "calc-early" })).toMatchObject({ ok: false });
  });
});

describe("losses from earlier years, sent safely", () => {
  const add = (fetchImpl: unknown, now = NOW) =>
    addBroughtForwardLoss({
      companyId,
      userId: ownerId,
      taxYearBroughtForwardFrom: "2024-25",
      forTaxYear: YEAR,
      amount: "4,500",
      fraud: FRAUD,
      now,
      fetchImpl: fetchImpl as typeof fetch,
    });
  const later = new Date(NOW.getTime() + 3 * 60_000);

  it("sends once when two attempts arrive together", async () => {
    let posts = 0;
    const fetchImpl = vi.fn(async () => {
      posts++;
      await new Promise((r) => setTimeout(r, 20));
      return json({ lossId: "AAZZ1234567890a" }, 201);
    });
    const results = await Promise.all([add(fetchImpl), add(fetchImpl)]);
    expect(posts).toBe(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ error: expect.stringContaining("on its way") });
    expect(await db.select({ id: itsaLosses.hmrcLossId }).from(itsaLosses)).toEqual([{ id: "AAZZ1234567890a" }]);
  });

  it("asks HMRC first after an unanswered attempt", async () => {
    expect(await add(vi.fn(async () => json({ code: "SERVER_ERROR", message: "down" }, 503)))).toMatchObject({ ok: false });
    expect(await db.select({ id: itsaLosses.hmrcLossId }).from(itsaLosses)).toEqual([{ id: null }]);

    const methods: string[] = [];
    const check = vi.fn(async (_url: URL, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      return json({
        losses: [{ lossId: "HELD0000000001a", businessId: SE, typeOfLoss: "self-employment", taxYearBroughtForwardFrom: "2024-25" }],
      });
    });
    // Straight away it's still taken to be on its way; a few minutes on, Alfa asks HMRC.
    expect(await add(vi.fn())).toMatchObject({ ok: false, error: expect.stringContaining("on its way") });
    expect(await add(check, later)).toMatchObject({ ok: false, error: expect.stringContaining("wasn't sent again") });
    expect(methods).toEqual(["GET"]);
    expect(await db.select({ id: itsaLosses.hmrcLossId }).from(itsaLosses)).toEqual([{ id: "HELD0000000001a" }]);
  });

  it("lets only one of two retries at once send", async () => {
    await add(vi.fn(async () => json({ code: "SERVER_ERROR", message: "down" }, 503)));
    let posts = 0;
    const fetchImpl = vi.fn(async (_url: URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts++;
        return json({ lossId: "AAZZ1234567890c" }, 201);
      }
      await new Promise((r) => setTimeout(r, 20));
      return json({ code: "MATCHING_RESOURCE_NOT_FOUND", message: "none" }, 404);
    });
    const results = await Promise.all([add(fetchImpl, later), add(fetchImpl, later)]);
    expect(posts).toBe(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("lets the claim go when HMRC refuses", async () => {
    expect(await add(vi.fn(async () => json({ code: "RULE_TAX_YEAR_NOT_SUPPORTED", message: "no" }, 400)))).toMatchObject({ ok: false });
    expect(await db.select().from(itsaLosses)).toEqual([]);
    expect(await add(vi.fn(async () => json({ lossId: "AAZZ1234567890b" }, 201)))).toEqual({ ok: true });
  });
});

describe("losses from earlier years", () => {
  it("are recorded with HMRC once per year", async () => {
    const fetchImpl = vi.fn(async () => json({ lossId: "AAZZ1234567890a" }, 201));
    const add = (year: string, amount: string, f: unknown = fetchImpl) =>
      addBroughtForwardLoss({ companyId, userId: ownerId, taxYearBroughtForwardFrom: year, forTaxYear: YEAR, amount, fraud: FRAUD, now: NOW, fetchImpl: f as typeof fetch });
    expect(await add("2024-25", "4,500")).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://test-api.service.hmrc.gov.uk/individuals/losses/${NINO}/brought-forward-losses/tax-year/brought-forward-from/2024-25`,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      taxYearBroughtForwardFrom: "2024-25",
      businessId: SE,
      typeOfLoss: "self-employment",
      lossAmount: 4500,
    });
    expect(await db.select({ id: itsaLosses.hmrcLossId }).from(itsaLosses)).toEqual([{ id: "AAZZ1234567890a" }]);

    const again = vi.fn();
    expect(await add("2024-25", "1", again)).toMatchObject({ ok: false, error: expect.stringContaining("already") });
    expect(await add("2026-27", "1", again)).toMatchObject({ ok: false });
    expect(await add("2023-24", "nothing", again)).toMatchObject({ ok: false });
    expect(again).not.toHaveBeenCalled();
  });
});

describe("the final declaration", () => {
  it("waits for every step, then is made once and locks the books to the year end", async () => {
    expect(finalDeclarationBlockers(await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20"))).toEqual([
      "Enter the year-end adjustments and allowances, or confirm there are none.",
      "Ask HMRC for the final calculation.",
    ]);
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    await finalCalculation();
    expect(finalDeclarationBlockers(await getFinalDeclarationReadiness(companyId, YEAR, "2026-05-20"))).toEqual([]);

    expect(await declare(vi.fn(), { declared: false })).toMatchObject({ ok: false });
    expect(await declare(vi.fn(), { otherIncomeConfirmed: false })).toMatchObject({ ok: false });
    expect(await declare(vi.fn(), { calculationId: "calc-old" })).toMatchObject({ ok: false, error: expect.stringContaining("newer") });

    const fetchImpl = vi.fn(async () => json(null, 204, { "X-CorrelationId": "final-1" }));
    expect(await declare(fetchImpl)).toMatchObject({ ok: true, receiptId: "final-1" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://test-api.service.hmrc.gov.uk/individuals/calculations/${NINO}/self-assessment/${YEAR}/calc-final/final-declaration`,
    );
    expect(init.method).toBe("POST");

    const [row] = await db.select().from(taxSubmissions).where(eq(taxSubmissions.companyId, companyId));
    expect(row).toMatchObject({ kind: "itsa_final_declaration", periodKey: YEAR, receiptId: "final-1", lockedThrough: "2026-04-05" });
    const [company] = await db.select({ lock: companies.booksLockedThrough }).from(companies).where(eq(companies.id, companyId));
    expect(company?.lock).toBe("2026-04-05");
    const [final] = await db
      .select({ status: itsaObligations.status })
      .from(itsaObligations)
      .where(and(eq(itsaObligations.companyId, companyId), eq(itsaObligations.kind, "final_declaration")));
    expect(final?.status).toBe("fulfilled");
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining("Final declaration received") }));

    const again = vi.fn();
    expect(await declare(again)).toMatchObject({ ok: false, error: expect.stringContaining("already has") });
    expect(again).not.toHaveBeenCalled();
  });

  it("asks HMRC first after an unanswered attempt", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    await finalCalculation();
    expect(await declare(vi.fn(async () => json({ code: "SERVER_ERROR", message: "down" }, 503)))).toMatchObject({ ok: false });

    const methods: string[] = [];
    const fetchImpl = vi.fn(async (_url: URL, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      return json({
        obligations: [
          { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05", dueDate: "2027-01-31", status: "fulfilled", receivedDate: "2026-05-20" },
        ],
      });
    });
    expect(await declare(fetchImpl)).toMatchObject({ ok: false, error: expect.stringContaining("wasn't sent again") });
    expect(methods).toEqual(["GET"]);
    const [company] = await db.select({ lock: companies.booksLockedThrough }).from(companies).where(eq(companies.id, companyId));
    expect(company?.lock).toBe("2026-04-05");
  });

  it("refuses changes to the year's figures and losses once the declaration is made", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    await finalCalculation();
    await declare(vi.fn(async () => json(null, 204, { "X-CorrelationId": "final-2" })));
    const untouched = vi.fn();
    expect(await saveAnnualFigures(companyId, ownerId, YEAR, { annualInvestmentAllowance: "1" }, false)).toMatchObject({
      ok: false,
      error: expect.stringContaining("with HMRC"),
    });
    expect(
      await sendAnnualSummary({ companyId, userId: ownerId, taxYear: YEAR, fraud: FRAUD, now: NOW, fetchImpl: untouched as unknown as typeof fetch }),
    ).toMatchObject({ ok: false });
    expect(
      await addBroughtForwardLoss({
        companyId,
        userId: ownerId,
        taxYearBroughtForwardFrom: "2024-25",
        forTaxYear: YEAR,
        amount: "100",
        fraud: FRAUD,
        now: NOW,
        fetchImpl: untouched as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("with HMRC") });
    expect(untouched).not.toHaveBeenCalled();
  });

  it("isn't offered before the tax year ends, or with errors in HMRC's calculation", async () => {
    await saveAnnualFigures(companyId, ownerId, YEAR, {}, true);
    await finalCalculation(["Something is missing"]);
    const blockers = finalDeclarationBlockers(await getFinalDeclarationReadiness(companyId, YEAR, "2026-04-05"));
    expect(blockers).toEqual([
      "The final declaration can only be made once the tax year has ended on 5 April.",
      "HMRC's final calculation has errors to fix first.",
    ]);
  });
});
