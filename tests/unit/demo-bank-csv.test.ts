import { describe, expect, it } from "vitest";
import { StarlingCsvAdapter } from "@/lib/bank/starling-csv";
import {
  buildSampleStatementCsv,
  PENDING_RECEIPT_SUPPLIER,
  sampleStatementFilename,
  starlingCsv,
  type SampleStatementInput,
  type StarlingRow,
} from "@/lib/demo/bank-csv";
import { generateDemoBooks } from "@/lib/demo/generate";
import { LTD_PROFILE, SOLE_TRADER_PROFILE, type DemoProfile } from "@/lib/demo/story";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const TODAY = "2026-12-14";

function recentRow(date: string, counterparty: string, amount: string): { externalId: string; raw: StarlingRow } {
  const raw: StarlingRow = {
    Date: date,
    "Counter Party": counterparty,
    Reference: counterparty.toUpperCase(),
    Type: "CARD PAYMENT",
    "Amount (GBP)": amount,
    "Balance (GBP)": "1000.00",
  };
  const [parsed] = new StarlingCsvAdapter().parse(starlingCsv([raw]));
  return { externalId: parsed!.externalId, raw };
}

function input(overrides: Partial<SampleStatementInput> = {}): SampleStatementInput {
  return {
    companyId: COMPANY,
    today: TODAY,
    profile: LTD_PROFILE,
    openInvoices: [
      { number: "BWA-0101", clientName: "Northbridge Housing", balancePence: 360_000 },
      { number: "BWA-0102", clientName: "Silverline Logistics", balancePence: 240_000 },
      { number: "BWA-0103", clientName: "Harbour Dental, Ltd", balancePence: 180_000 },
      { number: "BWA-0104", clientName: "Kestrel Foods", balancePence: 96_000 },
    ],
    balancePence: 4_512_300,
    suppliers: [
      { counterparty: "Adobe", typicalPence: 6_599 },
      { counterparty: "RailPass UK", typicalPence: 8_200 },
      { counterparty: PENDING_RECEIPT_SUPPLIER, typicalPence: 4_500 },
      { counterparty: "OfficeHub Supplies", typicalPence: 3_100 },
      { counterparty: "=Zoom", typicalPence: 1_439 },
    ],
    recent: [
      recentRow("12/12/2026", "Pret A Manger", "-8.45"),
      recentRow("11/12/2026", "Shell", "-62.10"),
      recentRow("10/12/2026", "Older", "-1.00"),
    ],
    ...overrides,
  };
}

describe("buildSampleStatementCsv", () => {
  const csv = buildSampleStatementCsv(input());
  const rows = new StarlingCsvAdapter().parse(csv);

  it("parses with the Starling adapter", () => {
    expect(csv.split("\n")[0]).toBe("Date,Counter Party,Reference,Type,Amount (GBP),Balance (GBP)");
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r.externalId)).size).toBe(10);
  });

  it("pays invoices by their reference, one short by a bank fee", () => {
    const paid = rows.filter((r) => r.reference?.startsWith("BWA-"));
    expect(paid).toHaveLength(3);
    const owed = new Map(input().openInvoices.map((i) => [i.number, i.balancePence]));
    const exact = paid.filter((r) => r.amountPence === owed.get(r.reference!));
    expect(exact).toHaveLength(2);
    const short = paid.find((r) => r.amountPence !== owed.get(r.reference!))!;
    const fee = owed.get(short.reference!)! - short.amountPence;
    expect(fee).toBeGreaterThan(0);
    expect(fee).toBeLessThanOrEqual(1_500);
  });

  it("pays known suppliers and the Copper Kettle receipt", () => {
    const suppliers = rows.filter((r) => ["Adobe", "RailPass UK", "OfficeHub Supplies", "'=Zoom"].includes(r.counterparty!));
    expect(suppliers).toHaveLength(3);
    expect(suppliers.every((r) => r.amountPence < 0)).toBe(true);
    const kettle = rows.filter((r) => r.counterparty === PENDING_RECEIPT_SUPPLIER);
    expect(kettle).toEqual([expect.objectContaining({ amountPence: -6_840, description: "CARD PAYMENT" })]);
  });

  it("neutralises a cell a spreadsheet would run as a formula", () => {
    expect(csv).not.toMatch(/(^|,)=Zoom/m);
  });

  it("repeats the two latest rows, with the ids they already have", () => {
    const ids = input().recent.map((r) => r.externalId);
    expect(rows.filter((r) => ids.includes(r.externalId)).map((r) => r.externalId)).toEqual([ids[1], ids[0]]);
  });

  it("reads as a statement: in date order, the balance running to today's", () => {
    expect(rows.map((r) => r.bookedAt)).toEqual(rows.map((r) => r.bookedAt).sort());
    const balances = rows.map((r) => Math.round(Number(r.raw["balance (gbp)"]) * 100));
    for (let i = 1; i < rows.length; i++) expect(balances[i]! - balances[i - 1]!).toBe(rows[i]!.amountPence);
    const ids = new Set(input().recent.map((r) => r.externalId));
    const added = rows.filter((r) => !ids.has(r.externalId)).reduce((t, r) => t + r.amountPence, 0);
    expect(balances.at(-1)).toBe(input().balancePence + added);
  });

  it("never copies a row whose stored id an import wouldn't give it", () => {
    const [first, second, third] = input().recent;
    const csv = buildSampleStatementCsv(input({ recent: [{ ...first!, externalId: "demo-00042" }, second!, third!] }));
    const ids = new StarlingCsvAdapter().parse(csv).map((r) => r.externalId);
    expect(ids).not.toContain(first!.externalId);
    expect(ids).toContain(second!.externalId);
    expect(ids).toContain(third!.externalId);
  });

  it("dates new rows today and the previous working day", () => {
    const ids = new Set(input().recent.map((r) => r.externalId));
    const dates = new Set(rows.filter((r) => !ids.has(r.externalId)).map((r) => r.bookedAt));
    expect([...dates].sort()).toEqual(["2026-12-11", TODAY]);
  });

  it("is the same for the same company and day, and differs the next day", () => {
    expect(buildSampleStatementCsv(input())).toBe(csv);
    expect(buildSampleStatementCsv(input({ today: "2026-12-15" }))).not.toBe(csv);
  });

  it("still builds a file with no invoices, suppliers or history", () => {
    const sparse = buildSampleStatementCsv(input({ openInvoices: [], suppliers: [], recent: [] }));
    expect(new StarlingCsvAdapter().parse(sparse)).toHaveLength(2);
  });

  it("leaves out the receipt's card payment when the bank already has it", () => {
    const withReceipt = buildSampleStatementCsv(input({ pendingReceiptInBank: true }));
    const parsed = new StarlingCsvAdapter().parse(withReceipt);
    expect(parsed).toHaveLength(9);
    expect(parsed.filter((r) => r.counterparty === PENDING_RECEIPT_SUPPLIER)).toEqual([]);
  });

  it("names the file by date", () => {
    expect(sampleStatementFilename(TODAY)).toBe("starling-statement-sample-2026-12-14.csv");
  });
});

describe("demo bank transaction ids", () => {
  const PEOPLE = {
    leadId: "00000000-0000-4000-8000-000000000001",
    secondId: "00000000-0000-4000-8000-000000000002",
    accountantId: "00000000-0000-4000-8000-000000000003",
  };

  for (const profile of [LTD_PROFILE, SOLE_TRADER_PROFILE] as DemoProfile[]) {
    it(`match what a Starling import gives the same row (${profile.key})`, () => {
      const books = generateDemoBooks({ companyId: COMPANY, today: TODAY, people: PEOPLE, profile });
      const txs = books.bankTransactions;
      const parsed = new StarlingCsvAdapter().parse(starlingCsv(txs.map((t) => t.raw as StarlingRow)));
      expect(parsed).toHaveLength(txs.length);
      const repeats = txs.filter((t) => t.externalId.startsWith("demo-"));
      // Only a repeat of an identical row on the same account and day falls back.
      expect(repeats.length).toBeLessThan(txs.length / 50);
      txs.forEach((t, i) => {
        if (!t.externalId.startsWith("demo-")) expect(parsed[i]!.externalId).toBe(t.externalId);
      });
    });

    it(`keep ids unique per account (${profile.key})`, () => {
      const books = generateDemoBooks({ companyId: COMPANY, today: TODAY, people: PEOPLE, profile });
      const keys = books.bankTransactions.map((t) => `${t.bankAccountId}:${t.externalId}`);
      expect(new Set(keys).size).toBe(keys.length);
    });
  }
});
