import { describe, expect, it } from "vitest";
import { computeVatReturn, type VatContribution } from "@/lib/vat-return/calc";
import {
  boxItems,
  boxRows,
  changedBoxes,
  contributionHref,
  itemsNeedingReview,
  vatReturnBlockers,
} from "@/lib/vat-return/review";

const result = computeVatReturn({
  documents: [
    {
      kind: "invoice",
      id: "inv1",
      number: "DD-1",
      date: "2026-11-02",
      netPence: 150000,
      vatPence: 20000,
      lines: [
        { taxCode: "standard", quantity: 1, unitPricePence: 100000, vatRate: 20, discountPercent: 0, needsReview: false },
        { taxCode: "zero_rated", quantity: 1, unitPricePence: 50000, vatRate: 0, discountPercent: 0, needsReview: true },
      ],
    },
    {
      kind: "credit_note",
      id: "cn1",
      number: "CN-1",
      date: "2026-11-20",
      netPence: 10000,
      vatPence: 2000,
      lines: [{ taxCode: "standard", quantity: 1, unitPricePence: 10000, vatRate: 20, discountPercent: 0, needsReview: false }],
    },
  ],
  expenses: [
    { id: "e1", description: "Laptop", date: "2026-11-05", amountPence: 120000, vatPence: 20000, taxCode: "standard", needsReview: false },
    { id: "e2", description: "Hosting", date: "2026-11-06", amountPence: 5000, vatPence: 0, taxCode: "reverse_charge", needsReview: true },
  ],
});

describe("the review screen", () => {
  it("lists the nine boxes in order with HMRC's wording and units", () => {
    const rows = boxRows(result.boxes);
    expect(rows.map((r) => r.box)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rows[0]).toMatchObject({ label: "VAT due on sales and other outputs", unit: "pence", drillable: true });
    expect(rows[2]).toMatchObject({ drillable: false });
    expect(rows[5]).toMatchObject({ unit: "pounds", value: result.boxes.totalValueSalesExVAT });
  });

  it("opens Box 1 to sales VAT and the VAT Alfa accounts for itself", () => {
    const items = boxItems(result.contributions, 1);
    expect(items.map((i) => [i.contribution.reference, i.amountPence, i.selfAccounted])).toEqual([
      ["DD-1", 20000, false],
      ["CN-1", -2000, false],
      ["Hosting", 1000, true],
    ]);
  });

  it("opens Box 4 to purchase VAT, including self-accounted VAT", () => {
    const items = boxItems(result.contributions, 4);
    expect(items.map((i) => [i.contribution.reference, i.amountPence])).toEqual([
      ["Laptop", 20000],
      ["Hosting", 1000],
    ]);
  });

  it("opens Box 6 to net sales, zero rated ones included", () => {
    const items = boxItems(result.contributions, 6);
    expect(items.map((i) => [i.contribution.reference, i.contribution.taxCode, i.amountPence])).toEqual([
      ["DD-1", "standard", 100000],
      ["DD-1", "zero_rated", 50000],
      ["CN-1", "standard", -10000],
      ["Hosting", "reverse_charge", 5000],
    ]);
  });

  it("lists each document needing a tax code check once, and blocks preparing until then", () => {
    expect(itemsNeedingReview(result.contributions).map((c) => c.reference)).toEqual(["DD-1", "Hosting"]);
    expect(vatReturnBlockers(result)).toEqual(["2 documents have tax codes to check before the return can be prepared."]);
    expect(vatReturnBlockers({ contributions: [] })).toEqual([]);
  });

  it("says which boxes changed since the return was prepared", () => {
    expect(changedBoxes({ ...result.boxes }, result.boxes)).toEqual([]);
    expect(changedBoxes({ ...result.boxes, vatDueSales: 1, totalVatDue: 1, netVatDue: 1 }, result.boxes)).toEqual([1, 3, 5]);
  });

  it("links each document to its page", () => {
    const c = (kind: VatContribution["kind"]) => ({ kind, id: "x" });
    expect(contributionHref(c("invoice"))).toBe("/invoices/x");
    expect(contributionHref(c("credit_note"))).toBe("/credit-notes/x");
    expect(contributionHref(c("expense"))).toBe("/expenses/x");
  });
});
