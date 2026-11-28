import { describe, expect, it } from "vitest";
import {
  checkMtdForIncomeTax,
  finalDeclarationDueDate,
  isValidNino,
  lastFinishedTaxYear,
  maskNino,
  mtdTestYears,
  normaliseNino,
  poundsInputToPence,
  quarterlyPeriods,
  taxYearOf,
} from "@/lib/income-tax/mtd";
import { listDeadlines, type DeadlineInputs } from "@/lib/deadlines/calc";

describe("National Insurance numbers", () => {
  it("accepts HMRC's format, with or without spaces", () => {
    expect(isValidNino("AB 12 34 56 C")).toBe(true);
    expect(isValidNino("aa123456a")).toBe(true);
    expect(normaliseNino("ab 12 34 56 c")).toBe("AB123456C");
  });

  it("refuses prefixes HMRC never issues and missing letters", () => {
    expect(isValidNino("GB123456A")).toBe(false);
    expect(isValidNino("DA123456A")).toBe(false);
    expect(isValidNino("AO123456A")).toBe(false);
    expect(isValidNino("AB123456E")).toBe(false);
    expect(isValidNino("QQ123456C")).toBe(false);
    expect(isValidNino("AB12345C")).toBe(false);
  });

  it("is shown masked", () => {
    expect(maskNino("AB123456C")).toBe("AB ** ** 56 C");
  });
});

describe("tax years", () => {
  it("run from 6 April to 5 April", () => {
    expect(taxYearOf("2026-04-05")).toBe("2025-26");
    expect(taxYearOf("2026-04-06")).toBe("2026-27");
    expect(taxYearOf("2099-12-31")).toBe("2099-00");
    expect(lastFinishedTaxYear("2026-11-28")).toBe("2025-26");
  });

  it("have four cumulative quarterly periods and a final declaration on 31 January", () => {
    expect(quarterlyPeriods("2027-28").map((q) => [q.periodStart, q.periodEnd, q.dueDate])).toEqual([
      ["2027-04-06", "2027-07-05", "2027-08-07"],
      ["2027-04-06", "2027-10-05", "2027-11-07"],
      ["2027-04-06", "2028-01-05", "2028-02-07"],
      ["2027-04-06", "2028-04-05", "2028-05-07"],
    ]);
    expect(finalDeclarationDueDate("2027-28")).toBe("2029-01-31");
  });
});

describe("whether Making Tax Digital for Income Tax applies", () => {
  it("asks about each year from 2024-25 to the current one", () => {
    expect(mtdTestYears("2026-11-28")).toEqual(["2024-25", "2025-26", "2026-27"]);
  });

  it("uses each year's threshold, and the earliest year over it decides", () => {
    expect(checkMtdForIncomeTax({ "2024-25": 4_000_000, "2025-26": 3_500_000 })).toMatchObject({
      status: "required",
      startsOn: "2027-04-06",
      testYear: "2025-26",
    });
    expect(checkMtdForIncomeTax({ "2024-25": 6_000_000, "2025-26": 6_000_000 })).toMatchObject({
      startsOn: "2026-04-06",
    });
    expect(checkMtdForIncomeTax({ "2026-27": 2_000_001 })).toMatchObject({ startsOn: "2028-04-06" });
  });

  it("needs income over the threshold, not equal to it", () => {
    expect(checkMtdForIncomeTax({ "2025-26": 3_000_000 })).toEqual({ status: "not_yet", checkedYears: ["2025-26"] });
    expect(checkMtdForIncomeTax(null)).toEqual({ status: "unknown" });
    expect(checkMtdForIncomeTax({ "2023-24": 9_000_000 })).toEqual({ status: "unknown" });
  });

  it("reads amounts as typed", () => {
    expect(poundsInputToPence("£32,500")).toBe(3_250_000);
    expect(poundsInputToPence("100.5")).toBe(10_050);
    expect(poundsInputToPence("lots")).toBeNull();
  });
});

describe("Income Tax deadlines", () => {
  const soleTrader: DeadlineInputs = {
    entityType: "sole_trader",
    financialYearEndMonth: 3,
    vatRegistered: false,
    vatQuarterEndMonth: 3,
    incorporatedOn: null,
    accountsDue: null,
    confirmationStatementDue: null,
  };

  it("adds worked-out quarterly updates from when MTD starts, and calls the return a final declaration", () => {
    const deadlines = listDeadlines({ ...soleTrader, mtdIncomeTaxFrom: "2027-04-06" }, "2026-12-01", "2028-02-28");
    expect(deadlines.filter((d) => d.kind === "itsa_quarterly").map((d) => d.dueDate)).toEqual([
      "2027-08-07",
      "2027-11-07",
      "2028-02-07",
    ]);
    const returns = deadlines.filter((d) => d.kind === "self_assessment");
    expect(returns.map((d) => [d.dueDate, d.label])).toEqual([
      ["2027-01-31", "Self Assessment return and payment"],
      ["2028-01-31", "Self Assessment return and payment"],
    ]);
    const later = listDeadlines({ ...soleTrader, mtdIncomeTaxFrom: "2027-04-06" }, "2028-06-01", "2029-02-28");
    expect(later.find((d) => d.kind === "self_assessment")).toMatchObject({
      dueDate: "2029-01-31",
      label: "Final declaration and payment",
    });
  });

  it("shows no quarterly updates until MTD applies", () => {
    expect(listDeadlines(soleTrader, "2026-12-01", "2028-02-28").some((d) => d.kind === "itsa_quarterly")).toBe(false);
  });

  it("uses HMRC's dates once synced, with what HMRC has received", () => {
    const deadlines = listDeadlines({ ...soleTrader, mtdIncomeTaxFrom: "2027-04-06" }, "2026-06-01", "2027-06-30", null, [
      { kind: "quarterly", periodStart: "2026-04-06", periodEnd: "2026-07-05", dueDate: "2026-08-07", status: "fulfilled", receivedOn: "2026-08-01" },
      { kind: "quarterly", periodStart: "2026-04-06", periodEnd: "2026-09-30", dueDate: "2026-11-07", status: "open", receivedOn: null },
      { kind: "final_declaration", periodStart: "2025-04-06", periodEnd: "2026-04-05", dueDate: "2027-01-31", status: "open", receivedOn: null },
    ]);
    expect(deadlines.filter((d) => d.kind === "itsa_quarterly")).toMatchObject([
      { dueDate: "2026-08-07", source: "hmrc", hmrcReceivedOn: "2026-08-01" },
      { dueDate: "2026-11-07", source: "hmrc", hmrcReceivedOn: null, period: "6 April 2026 to 30 September 2026" },
    ]);
    expect(deadlines.filter((d) => d.kind === "self_assessment")).toEqual([
      expect.objectContaining({ dueDate: "2027-01-31", label: "Final declaration and payment", source: "hmrc" }),
    ]);
  });
});
