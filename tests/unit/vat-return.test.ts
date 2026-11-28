import { describe, expect, it } from "vitest";
import {
  allocate,
  computeVatReturn,
  hmrcVatReturnBody,
  wholePounds,
  type VatDocumentInput,
  type VatExpenseInput,
  type VatLineInput,
} from "@/lib/vat-return/calc";
import type { TaxCode } from "@/lib/tax-codes";

function line(taxCode: TaxCode, pricePence: number, vatRate = 0, extra: Partial<VatLineInput> = {}): VatLineInput {
  return { taxCode, quantity: 1, unitPricePence: pricePence, vatRate, discountPercent: 0, needsReview: false, ...extra };
}

function invoice(id: string, lines: VatLineInput[], totals?: { netPence: number; vatPence: number }): VatDocumentInput {
  const netPence = totals?.netPence ?? lines.reduce((n, l) => n + l.unitPricePence, 0);
  const vatPence = totals?.vatPence ?? lines.reduce((n, l) => n + Math.round((l.unitPricePence * l.vatRate) / 100), 0);
  return { kind: "invoice", id, number: id.toUpperCase(), date: "2026-11-10", netPence, vatPence, lines };
}

function expense(id: string, taxCode: TaxCode, amountPence: number, vatPence = 0): VatExpenseInput {
  return { id, description: id, date: "2026-11-12", amountPence, vatPence, taxCode, needsReview: false };
}

describe("allocate", () => {
  it("splits a total in proportion, adding up exactly", () => {
    const parts = allocate(1000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(allocate(850, [10000, 5000])).toEqual([567, 283]);
    expect(allocate(0, [10, 20])).toEqual([0, 0]);
  });

  it("puts everything on one part when there is no weight", () => {
    expect(allocate(5, [0, 0])).toEqual([5, 0]);
    expect(allocate(7, [])).toEqual([]);
  });
});

describe("whole pounds for Boxes 6 to 9", () => {
  it("drops the pence, towards zero", () => {
    expect(wholePounds(123499)).toBe(1234);
    expect(wholePounds(-123499)).toBe(-1234);
    expect(wholePounds(99)).toBe(0);
  });
});

describe("the nine boxes", () => {
  it("puts standard rate sales and purchases in Boxes 1, 4, 6 and 7", () => {
    const r = computeVatReturn({
      documents: [invoice("inv1", [line("standard", 100000, 20)])],
      expenses: [expense("exp1", "standard", 12000, 2000)],
    });
    expect(r.boxes).toEqual({
      vatDueSales: 20000,
      vatDueAcquisitions: 0,
      totalVatDue: 20000,
      vatReclaimedCurrPeriod: 2000,
      netVatDue: 18000,
      totalValueSalesExVAT: 1000,
      totalValuePurchasesExVAT: 100,
      totalValueGoodsSuppliedExVAT: 0,
      totalAcquisitionsExVAT: 0,
    });
    expect(r.netVatPence).toBe(18000);
    expect(r.warnings).toEqual([]);
  });

  it("counts zero rated, exempt, overseas and reverse charge sales in Box 6 but not Box 1", () => {
    const r = computeVatReturn({
      documents: [
        invoice("inv1", [
          line("zero_rated", 10000),
          line("exempt", 20000),
          line("outside_scope", 30000),
          line("reverse_charge", 40000),
          line("export", 50000),
        ]),
      ],
      expenses: [],
    });
    expect(r.boxes.vatDueSales).toBe(0);
    expect(r.boxes.totalValueSalesExVAT).toBe(1500);
    expect(r.boxes.totalValueGoodsSuppliedExVAT).toBe(0);
  });

  it("puts goods from Northern Ireland to the EU in Boxes 6 and 8", () => {
    const r = computeVatReturn({ documents: [invoice("inv1", [line("eu_supply", 25050)])], expenses: [] });
    expect(r.boxes.totalValueSalesExVAT).toBe(250);
    expect(r.boxes.totalValueGoodsSuppliedExVAT).toBe(250);
    expect(r.valuesPence.box8).toBe(25050);
  });

  it("takes credit notes off Boxes 1 and 6", () => {
    const credit: VatDocumentInput = {
      ...invoice("cn1", [line("standard", 10000, 20)]),
      kind: "credit_note",
    };
    const r = computeVatReturn({ documents: [invoice("inv1", [line("standard", 100000, 20)]), credit], expenses: [] });
    expect(r.boxes.vatDueSales).toBe(18000);
    expect(r.boxes.totalValueSalesExVAT).toBe(900);
    expect(r.contributions.find((c) => c.kind === "credit_note")).toMatchObject({ netPence: -10000, vatPence: -2000 });
  });

  it("leaves outside the scope purchases out of Box 7, but keeps zero rated and exempt ones", () => {
    const r = computeVatReturn({
      documents: [],
      expenses: [expense("wages", "outside_scope", 300000), expense("train", "zero_rated", 5000), expense("insurance", "exempt", 7000)],
    });
    expect(r.boxes.totalValuePurchasesExVAT).toBe(120);
    expect(r.boxes.vatReclaimedCurrPeriod).toBe(0);
  });

  it("accounts for reverse charge VAT in Boxes 1 and 4 so the VAT due doesn't change", () => {
    const r = computeVatReturn({ documents: [], expenses: [expense("saas", "reverse_charge", 50000)] });
    expect(r.boxes.vatDueSales).toBe(10000);
    expect(r.boxes.vatReclaimedCurrPeriod).toBe(10000);
    expect(r.boxes.netVatDue).toBe(0);
    expect(r.boxes.totalValueSalesExVAT).toBe(500);
    expect(r.boxes.totalValuePurchasesExVAT).toBe(500);
    expect(r.contributions[0]).toMatchObject({ selfAccountedVatPence: 10000, boxes: [1, 4, 6, 7] });
    expect(r.warnings).toEqual([{ code: "self_accounted_vat", count: 1 }]);
  });

  it("puts postponed import VAT in Boxes 1, 4 and 7 but not 6", () => {
    const r = computeVatReturn({ documents: [], expenses: [expense("import", "postponed_import", 80000)] });
    expect(r.boxes.vatDueSales).toBe(16000);
    expect(r.boxes.vatReclaimedCurrPeriod).toBe(16000);
    expect(r.boxes.totalValueSalesExVAT).toBe(0);
    expect(r.boxes.totalValuePurchasesExVAT).toBe(800);
  });

  it("shows a repayment as a positive Box 5 with a negative net figure", () => {
    const r = computeVatReturn({
      documents: [invoice("inv1", [line("zero_rated", 10000)])],
      expenses: [expense("laptop", "standard", 120000, 20000)],
    });
    expect(r.boxes.netVatDue).toBe(20000);
    expect(r.netVatPence).toBe(-20000);
  });

  it("splits a foreign currency invoice's sterling totals between its tax codes", () => {
    // Priced in euros (minor units); the books hold £850.00 net and £100.00 VAT.
    const doc = invoice("inv1", [line("standard", 50000, 20), line("zero_rated", 50000)], {
      netPence: 85000,
      vatPence: 10000,
    });
    const r = computeVatReturn({ documents: [doc], expenses: [] });
    expect(r.boxes.vatDueSales).toBe(10000);
    expect(r.valuesPence.box6).toBe(85000);
    const parts = r.contributions.map((c) => [c.taxCode, c.netPence, c.vatPence]);
    expect(parts).toEqual([
      ["standard", 42500, 10000],
      ["zero_rated", 42500, 0],
    ]);
  });

  it("uses an imported invoice's totals when it has no lines, and asks for a check", () => {
    const r = computeVatReturn({
      documents: [{ kind: "invoice", id: "imp", number: "OLD-1", date: "2026-11-01", netPence: 5000, vatPence: 1000, lines: [] }],
      expenses: [],
    });
    expect(r.boxes.vatDueSales).toBe(1000);
    expect(r.contributions[0]).toMatchObject({ taxCode: "standard", needsReview: true });
    expect(r.warnings).toEqual([
      { code: "needs_review", count: 1 },
      { code: "no_lines", count: 1 },
    ]);
  });

  it("counts lines and expenses whose tax code needs a check", () => {
    const r = computeVatReturn({
      documents: [invoice("inv1", [line("zero_rated", 1000, 0, { needsReview: true })])],
      expenses: [{ ...expense("e", "zero_rated", 500), needsReview: true }],
    });
    expect(r.warnings).toEqual([{ code: "needs_review", count: 2 }]);
  });
});

describe("the body sent to HMRC", () => {
  it("has pounds and pence for Boxes 1 to 5 and whole pounds for 6 to 9", () => {
    const r = computeVatReturn({
      documents: [invoice("inv1", [line("standard", 123456, 20)])],
      expenses: [expense("e", "standard", 1199, 199)],
    });
    expect(hmrcVatReturnBody("26A4", r.boxes, true)).toEqual({
      periodKey: "26A4",
      vatDueSales: 246.91,
      vatDueAcquisitions: 0,
      totalVatDue: 246.91,
      vatReclaimedCurrPeriod: 1.99,
      netVatDue: 244.92,
      totalValueSalesExVAT: 1234,
      totalValuePurchasesExVAT: 10,
      totalValueGoodsSuppliedExVAT: 0,
      totalAcquisitionsExVAT: 0,
      finalised: true,
    });
  });
});
