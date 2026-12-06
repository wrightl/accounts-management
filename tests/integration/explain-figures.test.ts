import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, expenses, invoices } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import type { SessionUser } from "@/lib/auth";
import { FIGURE_IDS, rangeKey, type FigureExplanation } from "@/lib/explain/figure-ids";

vi.mock("server-only", () => ({}));
// Drawing receipt PDFs for the demo is covered elsewhere; keep this one quick.
vi.mock("@/lib/demo/files", async (original) => ({
  ...(await original<typeof import("@/lib/demo/files")>()),
  renderReceiptPdf: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async () => ({ id: "sent" })),
}));

const { createDemoCompany } = await import("@/lib/demo/create");
const { getDashboardOverview } = await import("@/lib/dashboard/queries");
const { getSafeToPay } = await import("@/lib/safe-to-pay/queries");
const { getReservesPosition } = await import("@/lib/ledger/queries");
const { buildForecast } = await import("@/lib/forecast/engine");
const { getForecastInputs } = await import("@/lib/forecast/queries");
const { defaultReportPeriod, getProfitAndLoss } = await import("@/lib/reports/queries");
const { listVatReturnPeriods } = await import("@/lib/vat-return/periods");
const { getVatReturnForFiling } = await import("@/lib/vat-return/filing");
const { explainFigure, FigureNotAvailableError } = await import("@/lib/explain/figures");
const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");
const { todayIsoDate } = await import("@/lib/dates");
const { formatGBP } = await import("@/lib/money");
const { addDays } = await import("@/lib/ledger/corporation-tax");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let demoId: string;
let shortId: string;
let soleId: string;

function admin(companyId: string): SessionUser {
  return {
    userId: "user_explain",
    email: "explain@example.com",
    emailVerified: true,
    name: "Explain",
    role: "admin",
    localUserId: null,
    companyId,
    entityType: "limited_company",
    isDemo: false,
  };
}

function partsTotal(e: FigureExplanation): number {
  return e.parts.reduce((t, p) => t + p.pence, 0);
}

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);

  demoId = (
    await createDemoCompany({
      adminEmail: "explain.founder@example.com",
      accountantEmail: "explain.accountant@example.com",
    })
  ).companyId;

  // No bank balance and a tax bill to set aside: free cash is below nothing.
  const short = await seedCompany(db, { name: "Short Ltd", vatRegistered: true });
  shortId = short.id;
  const [client] = await db.insert(clients).values({ companyId: shortId, name: "Acme" }).returning();
  const today = todayIsoDate();
  await db.insert(invoices).values({
    companyId: shortId,
    number: "INV-1",
    clientId: client!.id,
    status: "sent",
    issueDate: today,
    dueDate: addDays(today, 14),
    netPence: 5_000_000,
    vatPence: 1_000_000,
    grossPence: 6_000_000,
  });
  await db.insert(expenses).values({
    companyId: shortId,
    description: "Laptop",
    spentAt: today,
    amountPence: 120_000,
    vatPence: 20_000,
    status: "company_paid",
  });

  soleId = (await seedCompany(db, { name: "Sole", entityType: "sole_trader" })).id;
}, 180_000);

afterAll(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("every figure's workings add up to the figure", () => {
  it.each(FIGURE_IDS)("%s, for the demo company", async (id) => {
    const e = await explainFigure(demoId, id);
    expect(e.parts.length).toBeGreaterThan(0);
    expect(partsTotal(e)).toBe(e.valuePence);
    expect(e.sentence).not.toMatch(/—/);
  });

  it.each(FIGURE_IDS)("%s, for a company short of cash", async (id) => {
    const e = await explainFigure(shortId, id);
    expect(partsTotal(e)).toBe(e.valuePence);
  });
});

describe("explanations match the figures on screen", () => {
  it.each(["this-month", "last-3-months", "fy", "trailing-12"])(
    "the Overview tiles, for %s",
    async (period) => {
      const overview = await getDashboardOverview(demoId, admin(demoId), period);
      for (const hero of overview.heroes) {
        const e = await explainFigure(demoId, `dashboard.${hero.key}`, { period });
        expect(e.valuePence, hero.key).toBe(hero.valuePence);
      }
    },
  );

  it("an earlier financial year the books don't reach falls back as the Overview does", async () => {
    const overview = await getDashboardOverview(demoId, admin(demoId), "fy-1999");
    const profit = overview.heroes.find((h) => h.key === "profit")!;
    const e = await explainFigure(demoId, "dashboard.profit", { period: "fy-1999" });
    expect(e.valuePence).toBe(profit.valuePence);
  });

  it("Safe to Pay and its parts", async () => {
    for (const companyId of [demoId, shortId]) {
      const s = await getSafeToPay(companyId);
      expect((await explainFigure(companyId, "safe_to_pay.now")).valuePence).toBe(s.result.safeNowPence);
      expect((await explainFigure(companyId, "safe_to_pay.vat_owed")).valuePence).toBe(
        s.result.vatOwedPence,
      );
      expect((await explainFigure(companyId, "safe_to_pay.corporation_tax")).valuePence).toBe(
        s.result.corporationTaxPence,
      );
    }
  });

  it("profits available to distribute", async () => {
    const r = await getReservesPosition(demoId);
    expect((await explainFigure(demoId, "reserves.available")).valuePence).toBe(r.availablePence);
  });

  it("the cash forecast's lowest point", async () => {
    for (const companyId of [demoId, shortId, soleId]) {
      const inputs = await getForecastInputs(companyId);
      const f = buildForecast({
        openingCashPence: inputs.cash.known ? inputs.cash.cashPence : 0,
        firstWeekStart: inputs.firstWeekStart,
        events: inputs.events,
        weeklySpendPence: inputs.weeklySpendPence,
        lowCashPence: 0,
      });
      const e = await explainFigure(companyId, "forecast.low_point");
      expect(e.valuePence).toBe(f.lowest.closingPence);
      expect(e.parts[0]!.label).toBe("Cash now");
      expect(partsTotal(e)).toBe(e.valuePence);
    }
  });

  it("VAT to pay on each return the VAT returns page works out", async () => {
    for (const companyId of [demoId, shortId]) {
      const { periods } = await listVatReturnPeriods(companyId);
      const unfiled = periods.filter((p) => p.status !== "filed");
      expect(unfiled.length).toBeGreaterThan(0);
      for (const p of unfiled) {
        const r = await getVatReturnForFiling(companyId, p);
        if (!r.ok) throw new Error(r.reason);
        const e = await explainFigure(companyId, "vat.due", { period: p.slug });
        expect(e.valuePence, p.slug).toBe(r.netVatPence);
        expect(partsTotal(e), p.slug).toBe(e.valuePence);
      }
    }
  });

  it("income and expenses on Reports, for its default dates and any others", async () => {
    const fy = await defaultReportPeriod(demoId);
    const ranges = [fy, { from: "2020-01-01", to: todayIsoDate() }, { from: fy.to, to: fy.from }];
    for (const { from, to } of ranges) {
      const pnl = await getProfitAndLoss(demoId, from, to);
      const period = rangeKey(from, to);
      const income = await explainFigure(demoId, "reports.income", { period });
      const costs = await explainFigure(demoId, "reports.costs", { period });
      expect(income.valuePence, period).toBe(pnl.incomePence);
      expect(costs.valuePence, period).toBe(pnl.expensePence);
      expect(partsTotal(income), period).toBe(income.valuePence);
      expect(partsTotal(costs), period).toBe(costs.valuePence);
    }
    // Without dates, the Reports page's own default.
    const pnl = await getProfitAndLoss(demoId, fy.from, fy.to);
    expect((await explainFigure(demoId, "reports.income")).valuePence).toBe(pnl.incomePence);
    expect((await explainFigure(demoId, "reports.income", { period: "nonsense" })).valuePence).toBe(
      pnl.incomePence,
    );
  });
});

describe("limits", () => {
  it("groups the smaller expense categories into one line", async () => {
    const e = await explainFigure(demoId, "reports.costs", {
      period: rangeKey("2020-01-01", todayIsoDate()),
    });
    expect(e.parts.length).toBeLessThanOrEqual(8);
  });

  it("says when there's no VAT return to explain", async () => {
    await expect(explainFigure(soleId, "vat.due")).rejects.toBeInstanceOf(FigureNotAvailableError);
    await expect(
      explainFigure(demoId, "vat.due", { period: "1999-01-01_1999-03-31" }),
    ).rejects.toThrow("There's no VAT return for those dates.");
  });

  it("shows where Safe to Pay is cut to nothing", async () => {
    const e = await explainFigure(shortId, "safe_to_pay.now");
    expect(e.valuePence).toBe(0);
    expect(e.parts.map((p) => p.label)).toContain("Can't pay out less than nothing");
    expect(e.notes[0]).toMatch(/doesn't know your bank balance/);
  });

  it("only counts one company's records", async () => {
    const e = await explainFigure(shortId, "dashboard.outstanding");
    expect(e.valuePence).toBe(6_000_000);
  });

  it("refuses limited-company figures for a sole trader", async () => {
    await expect(explainFigure(soleId, "safe_to_pay.now")).rejects.toBeInstanceOf(
      FigureNotAvailableError,
    );
    const e = await explainFigure(soleId, "dashboard.profit");
    expect(e.valuePence).toBe(0);
  });
});

describe("the explain assistant tools", () => {
  const tool = (name: string) => ASSISTANT_TOOLS.find((t) => t.name === name)!;
  const run = (name: string, companyId: string, input: unknown) =>
    tool(name).execute(
      { companyId, recordScope: "all", sources: [] },
      tool(name).inputSchema.parse(input),
    ) as Promise<Record<string, unknown>>;

  it("give the same workings as the panel", async () => {
    const profit = await explainFigure(demoId, "dashboard.profit", { period: "fy" });
    const out = await run("explain_figure", demoId, { figure: "dashboard.profit", period: "fy" });
    expect(out.sentence).toBe(profit.sentence);
    expect(out.workings).toHaveLength(profit.parts.length);

    const safe = await explainFigure(demoId, "safe_to_pay.now");
    const safeOut = await run("explain_safe_to_pay_figure", demoId, { figure: "safe_to_pay.now" });
    expect(safeOut.sentence).toBe(safe.sentence);
  });

  it("explain the forecast, Reports and VAT figures too", async () => {
    const low = await explainFigure(demoId, "forecast.low_point");
    const lowOut = await run("explain_forecast_figure", demoId, { figure: "forecast.low_point" });
    expect(lowOut.sentence).toBe(low.sentence);

    const period = rangeKey("2020-01-01", todayIsoDate());
    const costs = await explainFigure(demoId, "reports.costs", { period });
    const costsOut = await run("explain_report_figure", demoId, { figure: "reports.costs", period });
    expect(costsOut.value).toBe(formatGBP(costs.valuePence));
    expect(costsOut.workings).toHaveLength(costs.parts.length);

    const vatOut = await run("explain_report_figure", demoId, { figure: "vat.due" });
    expect(vatOut.sentence).toBe((await explainFigure(demoId, "vat.due")).sentence);
    expect(() => tool("explain_report_figure").inputSchema.parse({ figure: "vat.due", period: "fy" })).toThrow();
  });

  it("say when a figure doesn't apply", async () => {
    const out = await run("explain_safe_to_pay_figure", soleId, { figure: "reserves.available" });
    expect(out.error).toMatch(/limited companies/);
  });

  it("keep Safe to pay figures out of the Overview tool, and refuse unknown input", () => {
    const overview = tool("explain_figure").inputSchema;
    expect(() => overview.parse({ figure: "safe_to_pay.now" })).toThrow();
    expect(() => overview.parse({ figure: "dashboard.nope" })).toThrow();
    expect(() => overview.parse({ figure: "dashboard.profit", period: "forever" })).toThrow();
    expect(() => tool("explain_safe_to_pay_figure").inputSchema.parse({ figure: "dashboard.profit" })).toThrow();
  });
});
