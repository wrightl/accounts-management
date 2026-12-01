import { describe, expect, it } from "vitest";
import { summariseCalculation } from "@/lib/income-tax/calculation";
import { estimateIncomeTax } from "@/lib/income-tax/estimate";

describe("Alfa's own Income Tax estimate", () => {
  it("charges nothing up to the personal allowance", () => {
    expect(estimateIncomeTax(1_257_000, "2026-27")).toMatchObject({ incomeTaxPence: 0, class4Pence: 0, totalPence: 0 });
  });

  it("works out basic rate tax and Class 4 on a £50,000 profit", () => {
    expect(estimateIncomeTax(5_000_000, "2026-27")).toMatchObject({
      incomeTaxPence: 748_600,
      class4Pence: 224_580,
      totalPence: 973_180,
    });
  });

  it("tapers the personal allowance over £100,000", () => {
    expect(estimateIncomeTax(11_000_000, "2026-27")).toMatchObject({
      personalAllowancePence: 757_000,
      incomeTaxPence: 3_343_200,
      class4Pence: 345_660,
    });
  });

  it("charges the additional rate over £125,140, with no allowance left", () => {
    expect(estimateIncomeTax(15_000_000, "2026-27")).toMatchObject({
      personalAllowancePence: 0,
      incomeTaxPence: 5_370_300,
    });
  });

  it("treats a loss as no profit, and doesn't estimate years before 2024-25", () => {
    expect(estimateIncomeTax(-500_000, "2026-27")).toMatchObject({ profitPence: 0, totalPence: 0 });
    expect(estimateIncomeTax(5_000_000, "2023-24")).toBeNull();
  });
});

describe("reading HMRC's tax calculation", () => {
  it("picks out the figures Alfa shows, in pence", () => {
    const summary = summariseCalculation({
      metadata: {
        calculationId: "f2fb30e5-4ab6-4a29-b3c1-c7264259ff1c",
        taxYear: "2026-27",
        calculationType: "in-year",
        calculationTimestamp: "2026-08-08T09:35:15.094Z",
        periodTo: "2026-07-05",
      },
      calculation: {
        businessProfitAndLoss: [
          { incomeSourceType: "self-employment", taxableProfit: 20000 },
          { incomeSourceType: "uk-property", taxableProfit: 5000 },
        ],
        taxCalculation: {
          incomeTax: { totalIncomeTaxDue: 1486.0 },
          nics: { class4Nics: { totalAmount: 445.8 }, class2Nics: { amount: 0 } },
          totalIncomeTaxAndNicsDue: 1931.8,
        },
        endOfYearEstimate: { totalEstimatedIncome: 80000, incomeTaxNicAmount: 21000.5 },
      },
      messages: { warnings: [{ id: "C1", text: "Check your figures" }], errors: [] },
    });
    expect(summary).toEqual({
      calculationId: "f2fb30e5-4ab6-4a29-b3c1-c7264259ff1c",
      taxYear: "2026-27",
      calculationType: "in-year",
      calculatedAt: "2026-08-08T09:35:15.094Z",
      periodTo: "2026-07-05",
      totalDuePence: 193_180,
      incomeTaxDuePence: 148_600,
      class4Pence: 44_580,
      class2Pence: 0,
      taxableProfitPence: 2_000_000,
      endOfYear: { estimatedIncomePence: 8_000_000, taxAndNicsPence: 2_100_050 },
      errors: [],
      warnings: ["Check your figures"],
    });
  });

  it("returns null without a calculation id, and nulls for figures HMRC leaves out", () => {
    expect(summariseCalculation({})).toBeNull();
    expect(summariseCalculation({ metadata: { calculationId: "c", taxYear: "2026-27" } })).toMatchObject({
      totalDuePence: null,
      taxableProfitPence: null,
      endOfYear: null,
    });
  });
});
