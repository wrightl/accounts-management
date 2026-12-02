import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { expenses, invoices, taxSubmissions, users } from "@/db/schema";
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
  SECRET_BOX_KEY: Buffer.alloc(32, 7).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { createDemoCompany } = await import("@/lib/demo/create");
const { todayIsoDate } = await import("@/lib/dates");
const { addDays, DEMO_VAT_QUARTER_END_MONTH } = await import("@/lib/demo/calendar");
const { vatQuarterFor } = await import("@/lib/safe-to-pay/calc");
const { listVatReturnPeriods } = await import("@/lib/vat-return/periods");
const { getVatReturnForFiling, listFiledPeriodErrors } = await import("@/lib/vat-return/filing");
const { listVatReturnSubmissions } = await import("@/lib/vat-return/history");
const { submitVatReturn } = await import("@/lib/vat-return/submit");
const { getStoredVatAccount } = await import("@/lib/hmrc/vat-account");
const { getHmrcAccessToken, HmrcNotConnectedError } = await import("@/lib/hmrc/connections");

// Twenty days after a quarter ends: that quarter is over but not yet filed.
const lastQuarterEnd = addDays(vatQuarterFor(todayIsoDate(), DEMO_VAT_QUARTER_END_MONTH).start, -1);
const today = addDays(lastQuarterEnd, 20);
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
let adminId: string;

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
    adminEmail: "demo.admin@example.com",
    accountantEmail: "demo.accountant@example.com",
    today,
  });
  demoId = result.companyId;
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "demo.admin@example.com"));
  adminId = admin!.id;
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

describe("demo VAT history", () => {
  it("lists HMRC's periods: filed ones, one ready to file and the current one", async () => {
    const { periods, source } = await listVatReturnPeriods(demoId, today);
    expect(source).toBe("hmrc");
    expect(periods.filter((p) => p.status === "filed").length).toBeGreaterThanOrEqual(12);
    expect(periods.filter((p) => p.status === "open").map((p) => p.periodEnd)).toEqual([lastQuarterEnd]);
    expect(periods.filter((p) => p.status === "in_progress")).toHaveLength(1);
  });

  it("files every past return with the app's own figures and a DEMO- receipt", async () => {
    const { periods } = await listVatReturnPeriods(demoId, today);
    const filed = periods.filter((p) => p.status === "filed");
    for (const p of filed.slice(0, 4)) {
      const [submission] = await listVatReturnSubmissions(demoId, p.periodKey!);
      expect(submission?.outcome).toBe("accepted");
      expect(submission?.receiptId).toMatch(/^DEMO-\d{12}$/);
    }
    // Filed figures match the books, so no earlier return shows an error.
    const { errors, unchecked } = await listFiledPeriodErrors(demoId);
    expect(errors).toEqual([]);
    expect(unchecked).toEqual([]);
  }, 60_000);

  it("shows HMRC's payments matched to the bank lines that paid them", async () => {
    const account = await getStoredVatAccount(demoId);
    expect(account).not.toBeNull();
    expect(account!.payments.length).toBeGreaterThanOrEqual(3);
    expect(account!.payments.every((p) => p.bankTransaction !== null)).toBe(true);
    expect(account!.liabilities.length).toBeGreaterThanOrEqual(3);
    // What was paid is what the return said, so nothing shows as still owed.
    expect(account!.liabilities.map((l) => l.outstandingAmountPence)).toEqual(account!.liabilities.map(() => 0));
  });

  it("files the open return without calling HMRC", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 500 }));
    const { periods } = await listVatReturnPeriods(demoId, today);
    const open = periods.find((p) => p.status === "open")!;
    const figures = await getVatReturnForFiling(demoId, open);
    expect(figures.ok).toBe(true);
    if (!figures.ok) return;

    const result = await submitVatReturn({
      companyId: demoId,
      userId: adminId,
      slug: open.slug,
      declared: true,
      expectedBoxes: figures.boxes,
      fraud: FRAUD,
      now,
      fetchImpl,
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.receiptId).toMatch(/^DEMO-/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(emailMocks.sendEmail).not.toHaveBeenCalled();
    const after = await listVatReturnPeriods(demoId, today);
    expect(after.periods.find((p) => p.slug === open.slug)?.status).toBe("filed");
    const rows = await db
      .select({ receiptId: taxSubmissions.receiptId })
      .from(taxSubmissions)
      .where(and(eq(taxSubmissions.companyId, demoId), eq(taxSubmissions.periodKey, open.periodKey!)));
    expect(rows).toHaveLength(1);
  }, 60_000);

  it("never hands out an HMRC token for the demo", async () => {
    await expect(getHmrcAccessToken(demoId)).rejects.toBeInstanceOf(HmrcNotConnectedError);
  });

  it("invoices clients abroad in their currency, outside the scope of UK VAT", async () => {
    const foreign = await db
      .select({ currency: invoices.currency, vatPence: invoices.vatPence })
      .from(invoices)
      .where(and(eq(invoices.companyId, demoId), eq(invoices.currency, "USD")));
    expect(foreign.length).toBeGreaterThan(0);
    expect(foreign.every((i) => i.vatPence === 0)).toBe(true);
  });

  it("leaves only this quarter's uncertain tax codes to check", async () => {
    const quarterStart = addDays(lastQuarterEnd, 1);
    const flagged = await db
      .select({ spentAt: expenses.spentAt })
      .from(expenses)
      .where(and(eq(expenses.companyId, demoId), eq(expenses.taxCodeNeedsReview, true)));
    expect(flagged.every((e) => e.spentAt! >= quarterStart)).toBe(true);
  });
});
