import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyLineChoices,
  classifyAccount,
  dayFirstDate,
  parseTrialBalance,
  summariseTrialBalance,
  trialBalanceAmount,
  type TrialBalanceContext,
} from "@/lib/opening-balances/trial-balance";

/**
 * The trial balance fixtures follow the layouts of Xero's and QuickBooks
 * Online's Trial Balance report exports, with their title rows; they weren't
 * captured from either product.
 */
const fixture = (name: string) => readFileSync(join(__dirname, "../fixtures/imports", name), "utf8");

const context: TrialBalanceContext = {
  bankAccounts: [{ id: "bank-1", name: "Starling Business" }],
  directors: [{ id: "user-ada", name: "Ada Director" }],
};

describe("trialBalanceAmount", () => {
  it("reads the ways reports write amounts", () => {
    expect(trialBalanceAmount("1,234.56")).toBe(123_456);
    expect(trialBalanceAmount("£1,234.56")).toBe(123_456);
    expect(trialBalanceAmount("(12.00)")).toBe(-1_200);
    expect(trialBalanceAmount("12.00 CR")).toBe(-1_200);
    expect(trialBalanceAmount("12.00 DR")).toBe(1_200);
    expect(trialBalanceAmount("-5")).toBe(-500);
    expect(trialBalanceAmount("")).toBe(0);
    expect(trialBalanceAmount("-")).toBe(0);
    expect(trialBalanceAmount("twelve")).toBeNull();
  });
});

describe("dayFirstDate", () => {
  it("reads report dates, day first", () => {
    expect(dayFirstDate("31 March 2026")).toBe("2026-03-31");
    expect(dayFirstDate("31/03/2026")).toBe("2026-03-31");
    expect(dayFirstDate("31-03-26")).toBe("2026-03-31");
    expect(dayFirstDate("2026-03-31")).toBe("2026-03-31");
    expect(dayFirstDate("31/02/2026")).toBeNull();
  });
});

describe("classifyAccount", () => {
  const kind = (name: string, net = 100) => classifyAccount(name, net, context).kind;

  it("sorts the usual accounts", () => {
    expect(kind("Retained Earnings")).toBe("retained_earnings");
    expect(kind("Profit and loss reserve")).toBe("retained_earnings");
    expect(kind("Called up share capital")).toBe("share_capital");
    expect(kind("VAT Control")).toBe("vat");
    expect(kind("Corporation tax payable")).toBe("corporation_tax");
    expect(kind("PAYE and NIC")).toBe("paye");
    expect(kind("Trade debtors")).toBe("debtors");
    expect(kind("Accounts Payable")).toBe("creditors");
    expect(kind("Accruals")).toBe("creditors");
    expect(kind("Office equipment")).toBe("fixed_assets");
    expect(kind("Accumulated depreciation")).toBe("fixed_assets");
    expect(kind("Depreciation")).toBe("profit_and_loss");
    expect(kind("Sales")).toBe("profit_and_loss");
    expect(kind("Rent")).toBe("profit_and_loss");
    expect(kind("Suspense", 100)).toBe("other_asset");
    expect(kind("Suspense", -100)).toBe("other_liability");
  });

  it("matches whole words, so balance-sheet lines never land in the reserves by accident", () => {
    expect(kind("Other current liabilities", -100)).toBe("other_liability");
    expect(kind("Current assets", 100)).toBe("other_asset");
    expect(kind("Prepayments", 100)).toBe("other_asset");
    expect(kind("Income tax payable", -100)).toBe("other_liability");
    expect(kind("Corporate entertaining")).toBe("profit_and_loss");
    expect(kind("Flights")).toBe("other_asset");
    expect(kind("Loan from bank", -100)).toBe("other_liability");
    expect(kind("Bank charges")).toBe("profit_and_loss");
    expect(kind("Consultancy income", -100)).toBe("profit_and_loss");
  });

  it("takes dividends paid out of the reserves, and keeps dividends owed or received apart", () => {
    expect(kind("Dividends")).toBe("retained_earnings");
    expect(kind("Dividends paid")).toBe("retained_earnings");
    expect(kind("Dividends payable", -100)).toBe("other_liability");
    expect(kind("Dividends received", -100)).toBe("profit_and_loss");

    const parsed = parseTrialBalance(
      [
        "Account,Debit,Credit",
        "Starling Business,7000.00,",
        "Retained earnings,,10000.00",
        "Dividends,3000.00,",
        "Flights,500.00,",
        "Sales,,500.00",
      ].join("\n"),
      context,
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const summary = summariseTrialBalance(parsed.lines);
    expect(summary).toMatchObject({ balanced: true, reservesPence: 750_000 });
    expect(summary.unplaced.map((l) => l.accountName)).toEqual(["Flights"]);
  });

  it("matches bank accounts and directors by name, or the only one there is", () => {
    expect(classifyAccount("Starling Business", 100, context)).toMatchObject({ kind: "bank", bankAccountId: "bank-1" });
    expect(classifyAccount("Business Current Account", 100, context)).toMatchObject({ kind: "bank", bankAccountId: "bank-1" });
    expect(classifyAccount("Director's loan - Ada", -100, context)).toMatchObject({
      kind: "director_loan",
      directorUserId: "user-ada",
    });
    const two = { ...context, bankAccounts: [...context.bankAccounts, { id: "bank-2", name: "Savings" }] };
    expect(classifyAccount("Business Current Account", 100, two)).toMatchObject({ kind: "bank", bankAccountId: null });
  });
});

describe("parseTrialBalance", () => {
  for (const file of ["xero-trial-balance.csv", "quickbooks-trial-balance.csv"]) {
    it(`reads ${file} under its title rows, and it balances`, () => {
      const parsed = parseTrialBalance(fixture(file), context);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(parsed.asAtInFile).toBe("2026-03-31");
      expect(parsed.lines.some((l) => /total|revenue|expenses|assets/i.test(l.accountName) && l.accountName.length < 15)).toBe(false);
      const summary = summariseTrialBalance(parsed.lines);
      expect(summary).toMatchObject({
        debitPence: 2_290_000,
        creditPence: 2_290_000,
        balanced: true,
        // Retained earnings 1,200 plus the year's profit of 8,300.
        reservesPence: 950_000,
        directorBalances: [{ userId: "user-ada", pence: 100_000 }],
        bankBalances: [{ bankAccountId: "bank-1", pence: 980_000 }],
        debtorsPence: 240_000,
        unassigned: [],
      });
    });
  }

  it("uses Xero's year-to-date columns over the period's", () => {
    const parsed = parseTrialBalance(fixture("xero-trial-balance.csv"), context);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.lines.find((l) => l.accountName.startsWith("Rent"))).toMatchObject({ debitPence: 600_000 });
  });

  it("says when there are no debit and credit columns", () => {
    expect(parseTrialBalance("Account,Note\nBank,hello", context)).toMatchObject({ ok: false });
  });

  it("counts a negative figure against its column, but not a Cr or Dr label", () => {
    const parsed = parseTrialBalance(
      [
        "Account,Debit,Credit",
        "Starling Business,100.00,",
        "Sales,,(50.00)",
        "Rent,-20.00,",
        "Retained earnings,,30.00 Cr",
      ].join("\n"),
      context,
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.lines.find((l) => l.accountName === "Sales")).toMatchObject({ debitPence: 5_000, creditPence: 0 });
    expect(parsed.lines.find((l) => l.accountName === "Rent")).toMatchObject({ debitPence: 0, creditPence: 2_000 });
    expect(parsed.lines.find((l) => l.accountName === "Retained earnings")).toMatchObject({ creditPence: 3_000 });
  });

  it("reads a single signed balance column", () => {
    const parsed = parseTrialBalance("Account,Balance\nStarling Business,100.00\nRetained earnings,-100.00", context);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(summariseTrialBalance(parsed.lines)).toMatchObject({ balanced: true, reservesPence: 10_000 });
  });
});

describe("applyLineChoices", () => {
  it("applies choices by row and ignores another company's accounts", () => {
    const parsed = parseTrialBalance(fixture("quickbooks-trial-balance.csv"), context);
    if (!parsed.ok) throw new Error(parsed.error);
    const suspense = parsed.lines.find((l) => l.accountName === "Creditors")!;
    const bank = parsed.lines.find((l) => l.kind === "bank")!;
    const lines = applyLineChoices(
      parsed.lines,
      [
        { row: suspense.row, kind: "other_liability", bankAccountId: null, directorUserId: null },
        { row: bank.row, kind: "bank", bankAccountId: "someone-elses-bank", directorUserId: null },
      ],
      context,
    );
    expect(lines.find((l) => l.row === suspense.row)!.kind).toBe("other_liability");
    expect(lines.find((l) => l.row === bank.row)!.bankAccountId).toBeNull();
    expect(summariseTrialBalance(lines).unassigned.map((l) => l.row)).toEqual([bank.row]);
  });
});
