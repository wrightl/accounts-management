import { describe, expect, it } from "vitest";
import {
  hasActivity,
  monthRange,
  nextStep,
  numbersIn,
  pounds,
  previousMonth,
  templateSummary,
  usesOnlyNumbersFrom,
  type MonthFigures,
} from "@/lib/month-summary/compose";

const november: MonthFigures = {
  month: "2026-11",
  monthName: "November",
  previousMonthName: "October",
  inPence: 840_000,
  outPence: 510_000,
  profitPence: 330_000,
  previousProfitPence: 240_000,
  outstandingPence: 230_000,
  outstandingCount: 2,
  overduePence: 0,
  topCost: { category: "Software", pence: 120_000 },
  nextDeadline: { label: "VAT return and payment", dueDate: "2027-01-07" },
};

/** Every figure the summary was given, written as the summary writes amounts and counts. */
function givenNumbers(f: MonthFigures): Set<string> {
  const amounts = [
    f.inPence,
    f.outPence,
    f.profitPence,
    f.profitPence - f.previousProfitPence,
    f.outstandingPence,
    f.overduePence,
    f.topCost?.pence ?? 0,
  ].map(pounds);
  const plain = [String(f.outstandingCount), ...(f.nextDeadline ? [String(Number(f.nextDeadline.dueDate.slice(8)))] : [])];
  return new Set([...amounts, ...plain]);
}

describe("the month's summary in fixed words", () => {
  it("reads like the plan's example and ends with one thing to do", () => {
    expect(templateSummary(november)).toBe(
      "In November you earned £8,400 and spent £5,100, so you made £3,300. " +
        "That's £900 better than October. " +
        "Your biggest cost was software, at £1,200. " +
        "Clients still owe you £2,300 on 2 invoices, none of it late. " +
        "Next: VAT return and payment is due on 7 January.",
    );
  });

  it("only has amounts and counts from the figures it was given", () => {
    const cases: MonthFigures[] = [
      november,
      { ...november, profitPence: -45_050, inPence: 100_000, outPence: 145_050, overduePence: 80_000, outstandingCount: 1 },
      { ...november, outstandingPence: 0, outstandingCount: 0, topCost: null, nextDeadline: null },
      { ...november, previousProfitPence: 330_020 },
    ];
    for (const f of cases) {
      const given = givenNumbers(f);
      for (const n of numbersIn(templateSummary(f))) expect(given, `${n} in "${templateSummary(f)}"`).toContain(n);
    }
  });

  it("covers a loss, one late invoice and nothing owed", () => {
    const loss = { ...november, profitPence: -45_050, inPence: 100_000, outPence: 145_050, overduePence: 80_000, outstandingCount: 1 };
    expect(templateSummary(loss)).toContain("so you spent £451 more than you earned.");
    expect(templateSummary(loss)).toContain("on 1 invoice, and £800 of it is late.");
    expect(nextStep(loss)).toBe("Next: chase the £800 that's late.");
    const clear = { ...november, outstandingPence: 0, outstandingCount: 0, nextDeadline: null };
    expect(templateSummary(clear)).toContain("Nobody owes you anything right now.");
    expect(nextStep(clear)).toMatch(/^Next: nothing is urgent/);
    expect(templateSummary({ ...november, previousProfitPence: 330_020 })).toContain("about the same as October");
  });

  it("knows when there's nothing to say", () => {
    expect(hasActivity({ ...november, inPence: 0, outPence: 0, outstandingPence: 0 })).toBe(false);
    expect(hasActivity(november)).toBe(true);
  });

  it("works out months across a year end", () => {
    expect(previousMonth("2027-01")).toBe("2026-12");
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

describe("checking the AI's wording", () => {
  const source = templateSummary(november);

  it("accepts rewording that keeps the numbers", () => {
    expect(
      usesOnlyNumbersFrom(
        "November brought in £8,400 against £5,100 of spending, leaving you £3,300 ahead, £900 better than October.",
        source,
      ),
    ).toBe(true);
  });

  it("refuses a number it wasn't given, or one written differently", () => {
    expect(usesOnlyNumbersFrom("You made £3,400 in November.", source)).toBe(false);
    expect(usesOnlyNumbersFrom("Clients owe you £2,300 on 3 invoices.", source)).toBe(false);
    expect(usesOnlyNumbersFrom("You made 3,300 pounds.", source)).toBe(false);
    expect(usesOnlyNumbersFrom("You made £3,300.00.", source)).toBe(false);
    expect(usesOnlyNumbersFrom("That's 37% more than October.", source)).toBe(false);
  });
});
