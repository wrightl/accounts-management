import { describe, expect, it } from "vitest";
import {
  expenseImportHasErrors,
  parseExpenseImportCsv,
} from "@/lib/expenses/import-csv";

const founders = [
  { id: "f1", name: "Lee", email: "lee@example.com" },
  { id: "f2", name: "Alex", email: "alex@example.com" },
];

describe("parseExpenseImportCsv", () => {
  it("parses valid rows with amount", () => {
    const csv = [
      "date,description,amount_gbp,category,paid_by,status",
      "2026-04-01,Train ticket,45.00,Travel,lee@example.com,reimbursable",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows).toHaveLength(1);
    expect(rows[0].errors).toHaveLength(0);
    expect(rows[0].amountPence).toBe(4500);
    expect(rows[0].paidByUserId).toBe("f1");
    expect(rows[0].status).toBe("reimbursable");
  });

  it("parses mileage rows without amount_gbp", () => {
    const csv = [
      "date,description,miles,paid_by",
      "2026-04-02,Site visit,84,lee@example.com",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows[0].errors).toHaveLength(0);
    expect(rows[0].amountPence).toBe(3780);
    expect(rows[0].mileageMiles).toBe(84);
    expect(rows[0].description).toContain("84 miles @ 45p/mi");
  });

  it("uses HMRC's rate for each journey's date", () => {
    const csv = [
      "date,description,miles,paid_by",
      "2026-04-05,Before the change,10,lee@example.com",
      "2026-04-06,From the change,10,lee@example.com",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows.map((r) => r.mileageRatePence)).toEqual([45, 55]);
    expect(rows.map((r) => r.amountPence)).toEqual([450, 550]);
  });

  it("ignores a rate in the file for a sole trader, and keeps it for a company", () => {
    const csv = [
      "date,description,miles,mileage_rate_pence,paid_by",
      "2026-05-01,Site visit,10,40,lee@example.com",
    ].join("\n");
    const soleTrader = parseExpenseImportCsv(csv, founders, { rateEditable: false, lowerRatePence: null });
    expect(soleTrader[0].mileageRatePence).toBe(55);
    const company = parseExpenseImportCsv(csv, founders, { rateEditable: true, lowerRatePence: null });
    expect(company[0].mileageRatePence).toBe(40);
  });

  it("flags unknown paid_by in preview", () => {
    const csv = [
      "date,description,amount_gbp,paid_by",
      "2026-04-01,Supplies,10.00,unknown@example.com",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows[0].errors.some((e) => e.includes("Unknown paid_by"))).toBe(true);
    expect(expenseImportHasErrors(rows)).toBe(true);
  });

  it("reads the old Meals name as Subsistence", () => {
    const csv = [
      "date,description,amount_gbp,category,paid_by,status",
      "2026-04-01,Lunch on site,9.50,Meals,lee@example.com,reimbursable",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows[0].errors).toHaveLength(0);
    expect(rows[0].category).toBe("Subsistence");
  });

  it("refuses Mileage on a row with no miles", () => {
    const csv = [
      "date,description,amount_gbp,category,paid_by,status",
      "2026-04-01,Fuel,60.00,Mileage,lee@example.com,reimbursable",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders);
    expect(rows[0].errors.some((e) => e.startsWith("Mileage is for mileage claims"))).toBe(true);
  });
});

describe("mileage rows past 10,000 miles", () => {
  it("previews the split with miles already claimed, and reads the vehicle", () => {
    const csv = [
      "date,description,miles,paid_by,vehicle",
      "2026-06-01,Trip,100,lee@example.com,car",
      "2026-06-01,Trip,100,lee@example.com,",
      "2026-06-01,Ride,100,lee@example.com,Motorbike",
      "2026-06-01,Flight,100,lee@example.com,plane",
    ].join("\n");
    const rows = parseExpenseImportCsv(csv, founders, undefined, {
      claimed: [{ driverId: "f1", taxYear: 2026, miles: 9_940 }],
      defaultDriverId: null,
    });
    expect(rows.map((r) => r.amountPence)).toEqual([60 * 55 + 40 * 25, 2_500, 2_400, 0]);
    expect(rows[2]!.vehicleType).toBe("motorcycle");
    expect(rows[3]!.errors).toEqual(["Unknown vehicle: plane"]);
  });
});
