import { describe, expect, it } from "vitest";
import type { VatBoxes } from "@/lib/vat-return/calc";
import {
  applyCorrections,
  correctionBlocker,
  errorThresholdPence,
  filedPeriodError,
  withinCorrectionWindow,
} from "@/lib/vat-return/corrections";
import { vatReturnBlockers } from "@/lib/vat-return/review";

const boxes = (over: Partial<VatBoxes> = {}): VatBoxes => ({
  vatDueSales: 20_000,
  vatDueAcquisitions: 0,
  totalVatDue: 20_000,
  vatReclaimedCurrPeriod: 5_000,
  netVatDue: 15_000,
  totalValueSalesExVAT: 1000,
  totalValuePurchasesExVAT: 250,
  totalValueGoodsSuppliedExVAT: 0,
  totalAcquisitionsExVAT: 0,
  ...over,
});

describe("HMRC's error threshold", () => {
  it("is £10,000, or 1% of Box 6 if more, up to £50,000", () => {
    expect(errorThresholdPence(0)).toBe(1_000_000);
    expect(errorThresholdPence(999_999)).toBe(1_000_000);
    expect(errorThresholdPence(2_500_000)).toBe(2_500_000);
    expect(errorThresholdPence(10_000_000)).toBe(5_000_000);
  });

  it("blocks a return whose corrections are over it, either way", () => {
    expect(correctionBlocker(1_000_000, 0)).toBeNull();
    expect(correctionBlocker(-1_000_001, 0)).toContain("VAT652");
    expect(correctionBlocker(2_000_000, 3_000_000)).toBeNull();
  });
});

describe("errors on a filed return", () => {
  it("is the change in net VAT, less what has been corrected already", () => {
    const error = filedPeriodError({
      periodKey: "26A3",
      periodStart: "2026-07-01",
      periodEnd: "2026-09-30",
      filed: boxes(),
      current: boxes({ totalVatDue: 26_000, vatReclaimedCurrPeriod: 5_500 }),
      correctedPence: 2_000,
    });
    expect(error).toMatchObject({ filedNetPence: 15_000, currentNetPence: 20_500, errorPence: 3_500 });
  });

  it("only reaches back four years from the return it goes on", () => {
    expect(withinCorrectionWindow("2022-12-31", "2027-02-07")).toBe(false);
    expect(withinCorrectionWindow("2023-03-31", "2027-02-07")).toBe(true);
  });
});

describe("applying corrections", () => {
  const base = { boxes: boxes(), netVatPence: 15_000 };

  it("adds more VAT owed to Box 1", () => {
    const r = applyCorrections(base, [
      { sourcePeriodKey: "a", sourcePeriodStart: "", sourcePeriodEnd: "", netErrorPence: 3_000 },
      { sourcePeriodKey: "b", sourcePeriodStart: "", sourcePeriodEnd: "", netErrorPence: -1_000 },
    ]);
    expect(r.correctionPence).toBe(2_000);
    expect(r.boxes).toMatchObject({ vatDueSales: 22_000, totalVatDue: 22_000, vatReclaimedCurrPeriod: 5_000, netVatDue: 17_000 });
    expect(r.netVatPence).toBe(17_000);
    expect(r.uncorrectedBoxes).toEqual(boxes());
  });

  it("adds VAT HMRC owes back to Box 4, and can turn the return into a repayment", () => {
    const r = applyCorrections(base, [
      { sourcePeriodKey: "a", sourcePeriodStart: "", sourcePeriodEnd: "", netErrorPence: -20_000 },
    ]);
    expect(r.boxes).toMatchObject({ vatDueSales: 20_000, vatReclaimedCurrPeriod: 25_000, netVatDue: 5_000 });
    expect(r.netVatPence).toBe(-5_000);
  });

  it("leaves Boxes 6 to 9 alone", () => {
    const r = applyCorrections(base, [{ sourcePeriodKey: "a", sourcePeriodStart: "", sourcePeriodEnd: "", netErrorPence: 500 }]);
    expect(r.boxes.totalValueSalesExVAT).toBe(1000);
    expect(r.boxes.totalValuePurchasesExVAT).toBe(250);
  });

  it("stops preparing when the corrections are over the limit", () => {
    const r = applyCorrections(base, [
      { sourcePeriodKey: "a", sourcePeriodStart: "", sourcePeriodEnd: "", netErrorPence: 1_200_000 },
    ]);
    expect(vatReturnBlockers({ contributions: [], ...r })).toEqual([expect.stringContaining("VAT652")]);
    expect(vatReturnBlockers({ contributions: [], ...applyCorrections(base, []) })).toEqual([]);
  });
});
