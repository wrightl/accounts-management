import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, expenses, invoices } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import type { SessionUser } from "@/lib/auth";
import { FIGURE_IDS, type FigureExplanation } from "@/lib/explain/figure-ids";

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
const { explainFigure, FigureNotAvailableError } = await import("@/lib/explain/figures");
const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");
const { todayIsoDate } = await import("@/lib/dates");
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
});

describe("limits", () => {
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
