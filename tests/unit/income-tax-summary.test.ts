import { describe, expect, it } from "vitest";
import { resolveMapping, UNCATEGORISED, type CategoryMapping } from "@/lib/income-tax/categories";
import {
  buildPeriodSummary,
  summaryBlockers,
  toHmrcCumulativeBody,
  type SummaryInput,
} from "@/lib/income-tax/summary";

const none = new Map<string, CategoryMapping>();

function input(over: Partial<SummaryInput> = {}): SummaryInput {
  return {
    basis: "accruals",
    fixedAssetThresholdPence: 25_000,
    turnover: [
      { kind: "invoice", id: "i1", ref: "INV-1", date: "2027-05-01", label: "Acme", pence: 1_000_000 },
      { kind: "credit_note", id: "c1", ref: "CN-1", date: "2027-06-01", label: "Acme", pence: -50_000 },
    ],
    otherIncome: [{ id: "b1", date: "2027-06-10", label: "Council", category: "Grant", pence: 20_000 }],
    expenses: [
      { id: "e1", ref: "EXP-1", date: "2027-04-10", label: "Train", category: "Travel", pence: 12_000 },
      { id: "e2", ref: "EXP-2", date: "2027-04-11", label: "Lunch", category: "Subsistence", pence: 3_000 },
      { id: "e3", ref: "EXP-3", date: "2027-04-12", label: "Laptop", category: "Equipment", pence: 120_000 },
      { id: "e4", ref: "EXP-4", date: "2027-04-13", label: "Cable", category: "Equipment", pence: 2_000 },
      { id: "e5", ref: "EXP-5", date: "2027-04-14", label: "Mystery", category: null, pence: 1_000 },
    ],
    writeOffs: [{ id: "w1", kind: "bad_debt", date: "2027-06-20", label: "Bust Ltd", pence: 7_000 }],
    mappings: none,
    ...over,
  };
}

const line = (s: ReturnType<typeof buildPeriodSummary>, name: string) => s.lines.find((l) => l.line === name)!;

describe("mapping Alfa's categories to HMRC's lines", () => {
  it("uses the business's choice over the default, and counts it as confirmed", () => {
    expect(resolveMapping("Subsistence", none)).toMatchObject({ line: "carVanTravelExpenses", confirmed: false });
    expect(resolveMapping("Subsistence", none).check).toContain("business entertainment");
    const saved = new Map([["Subsistence", { line: "businessEntertainmentCosts" as const, disallowable: true }]]);
    expect(resolveMapping("Subsistence", saved)).toEqual({
      line: "businessEntertainmentCosts",
      disallowable: true,
      confirmed: true,
      check: null,
    });
    expect(resolveMapping("Software", none)).toMatchObject({ line: "adminCosts", check: null });
  });
});

describe("the cumulative period summary", () => {
  it("adds up turnover, other income and each HMRC line", () => {
    const s = buildPeriodSummary(input());
    expect(s.turnoverPence).toBe(950_000);
    expect(s.otherIncomePence).toBe(20_000);
    expect(line(s, "carVanTravelExpenses").expensePence).toBe(15_000);
    expect(line(s, "irrecoverableDebts").expensePence).toBe(7_000);
    expect(line(s, "otherExpenses").expensePence).toBe(3_000);
    expect(s.totalExpensesPence).toBe(145_000);
  });

  it("treats equipment over the threshold as a capital cost on traditional accounting", () => {
    const s = buildPeriodSummary(input());
    expect(line(s, "depreciation")).toMatchObject({ expensePence: 120_000, disallowablePence: 120_000 });
    expect(s.profitPence).toBe(950_000 + 20_000 - 145_000 + 120_000);
    const cash = buildPeriodSummary(input({ basis: "cash", writeOffs: [] }));
    expect(line(cash, "depreciation").expensePence).toBe(0);
    expect(line(cash, "otherExpenses").expensePence).toBe(123_000);
  });

  it("counts a whole category as disallowable when the business says so", () => {
    const mappings = new Map([["Subsistence", { line: "businessEntertainmentCosts" as const, disallowable: true }]]);
    const s = buildPeriodSummary(input({ mappings }));
    expect(line(s, "businessEntertainmentCosts")).toMatchObject({ expensePence: 3_000, disallowablePence: 3_000 });
  });

  it("flags categories to check until they're confirmed", () => {
    const s = buildPeriodSummary(input());
    expect(s.checks.map((c) => c.category)).toEqual(["Equipment", UNCATEGORISED, "Subsistence"]);
    expect(s.uncategorisedCount).toBe(1);
    const confirmed = new Map([
      ["Subsistence", { line: "carVanTravelExpenses" as const, disallowable: false }],
      ["Equipment", { line: "otherExpenses" as const, disallowable: false }],
      [UNCATEGORISED, { line: "otherExpenses" as const, disallowable: false }],
    ]);
    expect(buildPeriodSummary(input({ mappings: confirmed })).checks).toEqual([]);
  });

  it("keeps every record behind each figure for the drill-down", () => {
    const s = buildPeriodSummary(input());
    expect(s.contributions.filter((c) => c.section === "carVanTravelExpenses").map((c) => c.ref)).toEqual([
      "EXP-1",
      "EXP-2",
    ]);
    expect(s.contributions.find((c) => c.id === "e3")?.reason).toContain("capital allowances");
  });

  it("can't be sent when credit notes outweigh sales", () => {
    const s = buildPeriodSummary(
      input({ turnover: [{ kind: "credit_note", id: "c1", ref: "CN-1", date: "2027-06-01", label: "", pence: -100 }] }),
    );
    expect(summaryBlockers(s)).toEqual([expect.stringContaining("below zero")]);
    expect(summaryBlockers(buildPeriodSummary(input()))).toEqual([]);
  });
});

describe("HMRC's request body", () => {
  it("sends pounds, leaves out empty lines and names disallowable lines HMRC's way", () => {
    const body = toHmrcCumulativeBody(buildPeriodSummary(input()), {
      periodStart: "2027-04-06",
      periodEnd: "2027-07-05",
    });
    expect(body).toEqual({
      periodDates: { periodStartDate: "2027-04-06", periodEndDate: "2027-07-05" },
      periodIncome: { turnover: 9500, other: 200 },
      periodExpenses: {
        carVanTravelExpenses: 150,
        irrecoverableDebts: 70,
        depreciation: 1200,
        otherExpenses: 30,
      },
      periodDisallowableExpenses: { depreciationDisallowable: 1200 },
    });
  });

  it("sends no expense objects when there are none", () => {
    const body = toHmrcCumulativeBody(buildPeriodSummary(input({ expenses: [], writeOffs: [] })), {
      periodStart: "2027-04-06",
      periodEnd: "2027-07-05",
    });
    expect(Object.keys(body)).toEqual(["periodDates", "periodIncome"]);
  });
});
