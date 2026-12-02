import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, dividendDeclarations, shareholders, users } from "@/db/schema";
import { resetServerEnvCache } from "@/env";

vi.mock("server-only", () => ({}));
// Drawing hundreds of receipt PDFs is covered by the unit test; keep this one quick.
vi.mock("@/lib/demo/files", async (original) => ({
  ...(await original<typeof import("@/lib/demo/files")>()),
  renderReceiptPdf: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
}));
const emailMocks = vi.hoisted(() => ({ sendEmail: vi.fn(async () => ({ id: "sent" })) }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: emailMocks.sendEmail,
}));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn(async () => {}) }));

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

const { createDemoCompany } = await import("@/lib/demo/create");
const { resetDemoCompany } = await import("@/lib/demo/reset");
const { listItsaPeriods } = await import("@/lib/income-tax/periods");
const { getItsaPeriodSummary } = await import("@/lib/income-tax/period-summary");
const { toHmrcCumulativeBody } = await import("@/lib/income-tax/summary");
const { getIncomeTaxSettings } = await import("@/lib/income-tax/settings");
const { checkMtdForIncomeTax } = await import("@/lib/income-tax/mtd");
const { listQuarterlySubmissions, quarterlyPeriodKey, quarterlyUpdateBlockers, submitQuarterlyUpdate } = await import(
  "@/lib/income-tax/submit"
);
const { getStoredItsa } = await import("@/lib/hmrc/itsa");
const { listVatReturnPeriods } = await import("@/lib/vat-return/periods");
const { getProfitAndLoss } = await import("@/lib/reports/queries");

// The July quarter has been sent; the October one has ended and is due on 7 November.
const today = "2026-10-20";
const now = new Date(`${today}T12:00:00Z`);

const FRAUD = {
  method: "WEB_APP_VIA_SERVER" as const,
  userId: "u",
  deviceId: null,
  web: null,
  publicIp: null,
  publicPort: null,
  publicIpAt: now,
  multiFactor: [],
};

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let demoId: string;
let ownerId: string;

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  resetServerEnvCache();
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const result = await createDemoCompany({
    adminEmail: "sole.owner@example.com",
    accountantEmail: "sole.accountant@example.com",
    today,
    story: "sole_trader",
  });
  demoId = result.companyId;
  const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.email, "sole.owner@example.com"));
  ownerId = owner!.id;
}, 180_000);

afterAll(async () => {
  setTestDb(null);
  await ctx.client.close();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetServerEnvCache();
});

describe("the sole-trader demo", () => {
  it("is a VAT-registered sole trader with no shares or dividends", async () => {
    const [company] = await db
      .select({ entityType: companies.entityType, name: companies.name, isDemo: companies.isDemo, vat: companies.vatRegistered })
      .from(companies)
      .where(eq(companies.id, demoId));
    expect(company).toEqual({ entityType: "sole_trader", name: "Morgan Strategy", isDemo: true, vat: true });
    expect(await db.select().from(shareholders).where(eq(shareholders.companyId, demoId))).toEqual([]);
    expect(await db.select().from(dividendDeclarations).where(eq(dividendDeclarations.companyId, demoId))).toEqual([]);
  });

  it("makes a profit each finished year", async () => {
    for (const [from, to] of [
      ["2024-04-01", "2025-03-31"],
      ["2025-04-01", "2026-03-31"],
    ] as const) {
      const pl = await getProfitAndLoss(demoId, from, to);
      expect(pl.profitPence, `${from} to ${to}`).toBeGreaterThan(0);
    }
  });

  it("is in Making Tax Digital for Income Tax from April 2026, with a National Insurance number", async () => {
    const settings = await getIncomeTaxSettings(demoId);
    expect(settings.nino).toBe("ZY999999A");
    expect(checkMtdForIncomeTax(settings.itsaQualifyingIncome)).toMatchObject({ status: "required", startsOn: "2026-04-06" });
    const stored = await getStoredItsa(demoId);
    expect(stored?.businesses.filter((b) => b.linked)).toHaveLength(1);
  });

  it("lists HMRC's quarters: July sent with a DEMO- reference, October ready to send", async () => {
    const { periods, source } = await listItsaPeriods(demoId, today);
    expect(source).toBe("hmrc");
    const july = periods.find((p) => p.periodEnd === "2026-07-05");
    const october = periods.find((p) => p.periodEnd === "2026-10-05");
    expect(july?.status).toBe("filed");
    expect(october?.status).toBe("open");

    const stored = await getStoredItsa(demoId);
    const businessId = stored!.businesses.find((b) => b.linked)!.businessId;
    const [sent] = await listQuarterlySubmissions(demoId, quarterlyPeriodKey(businessId, "2026-07-05"));
    expect(sent?.receiptId).toMatch(/^DEMO-\d{12}$/);
  });

  it("sends the October update without calling HMRC", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 500 }));
    const { periods } = await listItsaPeriods(demoId, today);
    const october = periods.find((p) => p.periodEnd === "2026-10-05")!;
    const summary = await getItsaPeriodSummary(demoId, october);
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    // Where the server can't seal a National Insurance number the demo has
    // none; it still sends, because a demo sends nothing to HMRC.
    await db.update(companies).set({ nino: null }).where(eq(companies.id, demoId));
    // Nothing to sort out first: categories are confirmed.
    expect(quarterlyUpdateBlockers(summary.summary)).toEqual([]);

    const result = await submitQuarterlyUpdate({
      companyId: demoId,
      userId: ownerId,
      slug: october.slug,
      expectedBody: toHmrcCumulativeBody(summary.summary, october),
      fraud: FRAUD,
      now,
      fetchImpl,
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.receiptId).toMatch(/^DEMO-/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(emailMocks.sendEmail).not.toHaveBeenCalled();
    const after = await listItsaPeriods(demoId, today);
    expect(after.periods.find((p) => p.periodEnd === "2026-10-05")?.status).toBe("filed");
  }, 60_000);

  it("files VAT too, as the limited company does", async () => {
    const { periods, source } = await listVatReturnPeriods(demoId, today);
    expect(source).toBe("hmrc");
    expect(periods.some((p) => p.status === "filed")).toBe(true);
  });

  it("rebuilds as the sole trader on reset", async () => {
    await resetDemoCompany({ companyId: demoId, today });
    const [company] = await db
      .select({ entityType: companies.entityType })
      .from(companies)
      .where(and(eq(companies.id, demoId), eq(companies.isDemo, true)));
    expect(company?.entityType).toBe("sole_trader");
    const { periods } = await listItsaPeriods(demoId, today);
    // The update sent above is gone with the rest of the visit.
    expect(periods.find((p) => p.periodEnd === "2026-10-05")?.status).toBe("open");
  }, 180_000);
});
