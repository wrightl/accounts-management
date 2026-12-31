import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, expenses, itsaCategoryMappings } from "@/db/schema";
import { UNCATEGORISED } from "@/lib/income-tax/categories";
import { loadYearEndData } from "@/lib/year-end/data";
import { deriveFigures } from "@/lib/year-end/figures";
import { TAX_YEAR, seedYearEnd } from "./year-end-fixture";

vi.mock("server-only", () => ({}));

const { getCategoryMappings, getItsaPeriodSummary, saveCategoryMappings } = await import(
  "@/lib/income-tax/period-summary"
);
const { listItsaPeriods } = await import("@/lib/income-tax/periods");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

const WHOLE_YEAR = { periodStart: TAX_YEAR.from, periodEnd: TAX_YEAR.to };

describe("the quarterly update figures", () => {
  for (const basis of ["accruals", "cash"] as const) {
    it(`tie to the year-end pack's profit and loss on ${basis === "cash" ? "the cash basis" : "traditional accounting"}`, async () => {
      const { companyId } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: basis });
      const result = await getItsaPeriodSummary(companyId, WHOLE_YEAR);
      if (!result.ok) throw new Error("no summary");
      const { pnl } = deriveFigures(await loadYearEndData(companyId, TAX_YEAR));

      expect(result.basis).toBe(basis);
      // The pack counts the bank interest; the update leaves it for the tax return.
      expect(result.savingsInterestPence).toBe(3_000);
      expect(result.summary.turnoverPence + result.summary.otherIncomePence + result.savingsInterestPence).toBe(
        pnl.totalIncomePence,
      );
      expect(result.summary.totalExpensesPence).toBe(pnl.totalExpensesPence);
      expect(result.summary.profitPence).toBe(
        pnl.totalIncomePence - result.savingsInterestPence - pnl.totalExpensesPence,
      );
    });
  }

  it("puts each category on its HMRC line and flags the ones to check", async () => {
    const { companyId } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "accruals" });
    // Office is plainly admin costs; Other needs someone to say which line it belongs on.
    await db.insert(expenses).values({ companyId, description: "Odds and ends", category: "Other", spentAt: TAX_YEAR.from, amountPence: 1_000 });
    const result = await getItsaPeriodSummary(companyId, WHOLE_YEAR);
    if (!result.ok) throw new Error("no summary");
    const line = (name: string) => result.summary.lines.find((l) => l.line === name)!.expensePence;
    // Train tickets on the first and last days (20 + 40); office costs in the period (lamp 25, notebook 9).
    expect(line("carVanTravelExpenses")).toBe(6_000);
    expect(line("adminCosts")).toBe(3_400);
    expect(result.summary.checks.map((c) => c.category)).toEqual(["Other"]);
    // Bank interest is savings income, not business income.
    expect(result.summary.otherIncomePence).toBe(0);
    expect(result.savingsInterestPence).toBe(3_000);
  });

  it("follows the business's own choices once saved", async () => {
    const { companyId, owner } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "accruals" });
    expect(
      await saveCategoryMappings(companyId, owner.id, [{ category: "Office", line: "premisesRunningCosts", disallowable: false }]),
    ).toEqual({ ok: true, count: 1 });
    const result = await getItsaPeriodSummary(companyId, WHOLE_YEAR);
    if (!result.ok) throw new Error("no summary");
    expect(result.summary.lines.find((l) => l.line === "premisesRunningCosts")!.expensePence).toBe(3_400);
    expect(result.summary.checks).toEqual([]);

    // Saving again replaces the choice rather than adding another.
    await saveCategoryMappings(companyId, owner.id, [{ category: "Office", line: "adminCosts", disallowable: true }]);
    expect(await getCategoryMappings(companyId)).toEqual(new Map([["Office", { line: "adminCosts", disallowable: true }]]));
  });

  it("needs an accounting basis", async () => {
    const { companyId } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: null });
    expect(await getItsaPeriodSummary(companyId, WHOLE_YEAR)).toEqual({ ok: false, reason: "no_basis" });
  });
});

describe("saving category mappings", () => {
  it("only takes Alfa's categories and HMRC's lines", async () => {
    const { companyId, owner } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "cash" });
    expect(await saveCategoryMappings(companyId, owner.id, [{ category: "Yachts", line: "adminCosts", disallowable: false }])).toMatchObject({ ok: false });
    expect(await saveCategoryMappings(companyId, owner.id, [{ category: "Office", line: "snacks", disallowable: false }])).toMatchObject({ ok: false });
    expect(
      await saveCategoryMappings(companyId, owner.id, [{ category: UNCATEGORISED, line: "otherExpenses", disallowable: false }]),
    ).toEqual({ ok: true, count: 1 });
    // A category given twice is saved once, with the last choice.
    expect(
      await saveCategoryMappings(companyId, owner.id, [
        { category: "Subsistence", line: "carVanTravelExpenses", disallowable: false },
        { category: "Subsistence", line: "businessEntertainmentCosts", disallowable: true },
      ]),
    ).toEqual({ ok: true, count: 1 });
    expect((await getCategoryMappings(companyId)).get("Subsistence")).toEqual({ line: "businessEntertainmentCosts", disallowable: true });
  });

  it("keeps each company's choices to itself", async () => {
    const a = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "cash" });
    const b = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "cash" });
    await saveCategoryMappings(a.companyId, a.owner.id, [{ category: "Subsistence", line: "businessEntertainmentCosts", disallowable: true }]);
    await saveCategoryMappings(b.companyId, b.owner.id, [{ category: "Subsistence", line: "carVanTravelExpenses", disallowable: false }]);
    expect((await getCategoryMappings(a.companyId)).get("Subsistence")).toEqual({ line: "businessEntertainmentCosts", disallowable: true });
    expect((await getCategoryMappings(b.companyId)).get("Subsistence")).toEqual({ line: "carVanTravelExpenses", disallowable: false });
    expect(await db.select().from(itsaCategoryMappings)).toHaveLength(2);
  });
});

describe("the quarterly periods", () => {
  it("works out the standard quarters that have started, newest first, until HMRC's are synced", async () => {
    const { companyId } = await seedYearEnd(db, { entityType: "sole_trader", period: TAX_YEAR, accountingBasis: "cash" });
    await db.update(companies).set({ itsaQualifyingIncome: { "2025-26": 4_000_000 } }).where(eq(companies.id, companyId));
    const { periods, source, mtdFrom } = await listItsaPeriods(companyId, "2026-11-28");
    expect({ source, mtdFrom }).toEqual({ source: "calculated", mtdFrom: "2027-04-06" });
    expect(periods.map((p) => [p.periodStart, p.periodEnd, p.dueDate, p.status])).toEqual([
      ["2026-04-06", "2027-01-05", "2027-02-07", "in_progress"],
      ["2026-04-06", "2026-10-05", "2026-11-07", "open"],
      ["2026-04-06", "2026-07-05", "2026-08-07", "open"],
    ]);
  });
});
