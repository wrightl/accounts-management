import { describe, expect, it } from "vitest";
import {
  hasActivity,
  monthRange,
  nextStep,
  numbersIn,
  pounds,
  previousMonth,
  summaryDraft,
  fillAiWording,
  templateSummary,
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

  it("works out the change from the profits as they're shown", () => {
    // £3,300.40 shows as £3,300 and £2,400.60 as £2,401, so the change is £899, not £900.
    const f = { ...november, profitPence: 330_040, previousProfitPence: 240_060 };
    expect(templateSummary(f)).toContain("so you made £3,300. That's £899 better than October.");
    expect(templateSummary({ ...november, profitPence: 330_040, previousProfitPence: 329_960 })).toContain(
      "about the same as October",
    );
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
  const draft = summaryDraft(november);

  it("gives the AI placeholders, not figures", () => {
    const prompt = draft.sentences.join(" ");
    expect(prompt).toBe(
      "In November you earned {money_in} and spent {money_out}, so you made {profit}. " +
        "That's {better_by} better than October. " +
        "Your biggest cost was software, at {biggest_cost}. " +
        "Clients still owe you {owed_to_you} on {unpaid_invoices}, none of it late.",
    );
    expect(prompt).not.toMatch(/[\d£]/);
  });

  it("puts the figures into rewording that keeps every placeholder in its place", () => {
    expect(
      fillAiWording(
        "November brought in {money_in} against {money_out} of spending, leaving you {profit} ahead, {better_by} better than October. " +
          "Software was your biggest cost at {biggest_cost}. Clients owe you {owed_to_you} across {unpaid_invoices}, and none of it is late.",
        draft,
      ),
    ).toBe(
      "November brought in £8,400 against £5,100 of spending, leaving you £3,300 ahead, £900 better than October. " +
        "Software was your biggest cost at £1,200. Clients owe you £2,300 across 2 invoices, and none of it is late.",
    );
  });

  it("refuses wording that swaps figures, even when every number is one it was given", () => {
    // The old check passed this: both amounts are real, but in and out are swapped.
    expect(
      fillAiWording(
        "In November {money_out} came in and {money_in} went out, so you made {profit}. That's {better_by} better than October. " +
          "Your biggest cost was software, at {biggest_cost}. Clients owe you {owed_to_you} on {unpaid_invoices}, none of it late.",
        draft,
      ),
    ).toBeNull();
    expect(
      fillAiWording(
        "In November £5,100 came in and £8,400 went out, so you made {profit}. That's {better_by} better than October. " +
          "Your biggest cost was software, at {biggest_cost}. Clients owe you {owed_to_you} on {unpaid_invoices}, none of it late.",
        draft,
      ),
    ).toBeNull();
  });

  it("refuses a missing, repeated or unknown placeholder, or any number of its own", () => {
    const good =
      "In November you earned {money_in} and spent {money_out}, so you made {profit}. That's {better_by} better than October. " +
      "Your biggest cost was software, at {biggest_cost}. Clients still owe you {owed_to_you} on {unpaid_invoices}, none of it late.";
    expect(fillAiWording(good, draft)).toBe(templateSummary(november).replace(/ Next: .*$/, ""));
    expect(fillAiWording(good.replace(" That's {better_by} better than October.", ""), draft)).toBeNull();
    expect(fillAiWording(good.replace("{profit}.", "{profit}, {profit} in all."), draft)).toBeNull();
    expect(fillAiWording(good.replace("{profit}", "{profit_after_tax}"), draft)).toBeNull();
    expect(fillAiWording(good.replace("better than October", "37% better than October"), draft)).toBeNull();
    expect(fillAiWording(good.replace("you made {profit}", "you made £{profit}"), draft)).toBeNull();
    expect(fillAiWording(good.replace("none of it late", "none of it late {"), draft)).toBeNull();
  });

  it("uses a placeholder for a loss and late money that says what it is", () => {
    const loss = summaryDraft({ ...november, profitPence: -45_050, previousProfitPence: 0, overduePence: 80_000 });
    const text = loss.sentences.join(" ");
    expect(text).toContain("so you spent {loss} more than you earned.");
    expect(text).toContain("That's {worse_by} worse than October.");
    expect(text).toContain("and {late} of it is late.");
  });
});
