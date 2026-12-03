import { normaliseHeader } from "@/lib/csv/headers";
import { parseCsv } from "@/lib/csv/parse";
import type { OpeningBalanceLineKind } from "@/db/schema";

/**
 * Reading a trial balance for the opening position (roadmap: moving from
 * Xero or QuickBooks). Pure, so the review screen and the save work from the
 * same file the same way.
 *
 * Alfa has no balance sheet. Bank lines set each account's opening balance,
 * director's loan lines set each director's opening loan, and retained
 * earnings (plus the year's profit and loss lines, which a trial balance at a
 * year end still holds) set the opening reserves. Every other line is kept
 * for the accountant.
 */

export const OPENING_LINE_KINDS: readonly { kind: OpeningBalanceLineKind; label: string }[] = [
  { kind: "bank", label: "Bank account" },
  { kind: "director_loan", label: "Director's loan" },
  { kind: "retained_earnings", label: "Retained earnings" },
  { kind: "profit_and_loss", label: "Income or expense (into retained earnings)" },
  { kind: "share_capital", label: "Share capital" },
  { kind: "debtors", label: "Customers owe (debtors)" },
  { kind: "creditors", label: "Suppliers owed (creditors)" },
  { kind: "vat", label: "VAT" },
  { kind: "corporation_tax", label: "Corporation tax" },
  { kind: "paye", label: "PAYE and National Insurance" },
  { kind: "fixed_assets", label: "Fixed assets" },
  { kind: "other_asset", label: "Other asset" },
  { kind: "other_liability", label: "Other liability" },
];

export function isOpeningLineKind(value: unknown): value is OpeningBalanceLineKind {
  return OPENING_LINE_KINDS.some((k) => k.kind === value);
}

export interface TrialBalanceLine {
  /** Row in the file, from 1, so a choice made on the review screen finds it again. */
  row: number;
  accountName: string;
  accountCode: string | null;
  debitPence: number;
  creditPence: number;
  kind: OpeningBalanceLineKind;
  bankAccountId: string | null;
  directorUserId: string | null;
}

export interface TrialBalanceContext {
  bankAccounts: readonly { id: string; name: string }[];
  directors: readonly { id: string; name: string }[];
}

export type ParsedTrialBalance =
  | { ok: true; lines: TrialBalanceLine[]; asAtInFile: string | null }
  | { ok: false; error: string };

const ACCOUNT = ["account", "account name", "name", "description", "account title", "nominal account"];
const CODE = ["account code", "code", "account number", "account no", "nominal code", "nominal"];
// Year-to-date columns hold the balance in Xero's layout, so they win over the period's.
const DEBIT = ["ytd debit", "debit ytd", "debit year to date", "year to date debit", "debit", "debits", "dr"];
const CREDIT = ["ytd credit", "credit ytd", "credit year to date", "year to date credit", "credit", "credits", "cr"];
const BALANCE = ["balance", "closing balance", "net", "amount"];

function find(headers: string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const index = headers.indexOf(alias);
    if (index >= 0) return index;
  }
  return -1;
}

/**
 * An amount in a Debit or Credit column. The column already says the side,
 * so a "Cr" or "Dr" after the figure only labels it; a minus sign or
 * brackets is a reversal and counts against the column.
 */
function columnAmount(raw: string | undefined): number | null {
  const amount = trialBalanceAmount(raw);
  if (amount == null) return null;
  return /\s*(cr|dr)\.?$/i.test((raw ?? "").trim()) ? Math.abs(amount) : amount;
}

/** Pence from "1,234.56", "(1,234.56)", "£1,234.56 CR" or "-12"; 0 when blank; null when unreadable. */
export function trialBalanceAmount(raw: string | undefined): number | null {
  let value = (raw ?? "").trim();
  if (!value || value === "-") return 0;
  let sign = 1;
  const suffix = /\s*(cr|dr)\.?$/i.exec(value);
  if (suffix) {
    if (suffix[1].toLowerCase() === "cr") sign = -1;
    value = value.slice(0, suffix.index).trim();
  }
  if (/^\(.*\)$/.test(value)) {
    sign = -sign;
    value = value.slice(1, -1);
  }
  value = value.replace(/[£,\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) return null;
  return sign * Math.round(Number(value) * 100);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** An ISO date from "31/03/2026", "31 March 2026" or "2026-03-31", day first; null if not a real date. */
export function dayFirstDate(raw: string): string | null {
  const v = raw.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(v);
  const named = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/.exec(v);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (numeric) [d, m, y] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3])];
  else if (named) {
    const month = MONTHS.indexOf(named[2].slice(0, 3).toLowerCase());
    if (month < 0) return null;
    [d, m, y] = [Number(named[1]), month + 1, Number(named[3])];
  } else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** A date written in a report's title rows, such as "As of 31 March 2026". */
function titleDate(rows: string[][]): string | null {
  for (const row of rows) {
    for (const cell of row) {
      const match = /(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{4}-\d{2}-\d{2})/.exec(cell);
      const iso = match ? dayFirstDate(match[1]) : null;
      if (iso) return iso;
    }
  }
  return null;
}

const words = (name: string) => name.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9&]+/g, " ").trim();
/**
 * Whether `text` (already through {@link words}) holds any of the phrases as
 * whole words. Matching whole words matters here: "rent" must not match
 * "current", nor "income" a line that is really "income tax payable", as the
 * result feeds the opening reserves.
 */
const hasAny = (text: string, phrases: readonly string[]) => {
  const padded = ` ${text} `;
  return phrases.some((p) => padded.includes(` ${p} `));
};

// Balance-sheet words that keep a line out of the profit and loss, whatever else it says.
const BALANCE_SHEET = [
  "payable", "payables", "receivable", "receivables", "liability", "liabilities", "provision", "provisions",
  "prepayment", "prepayments", "accrual", "accruals", "accrued", "deferred", "loan", "loans", "suspense",
  "control", "clearing", "income tax", "dividend", "dividends", "capital", "reserve", "reserves", "asset", "assets",
];

const PROFIT_AND_LOSS = [
  "sales", "revenue", "turnover", "income", "fees", "fee", "cost of sales", "cost of goods sold", "expense", "expenses",
  "rent", "rates", "wages", "salaries", "travel", "subscription", "subscriptions", "software", "advertising",
  "marketing", "insurance", "telephone", "internet", "postage", "printing", "stationery", "accountancy", "legal",
  "interest", "depreciation", "entertainment", "entertaining", "meals", "training", "consulting", "consultancy", "contractor",
  "contractors", "light", "heat", "utilities", "repairs", "sundry", "sundries",
];

/** What a line most likely is, from its name. The review screen lets people change it. */
export function classifyAccount(
  accountName: string,
  debitMinusCredit: number,
  context: TrialBalanceContext,
): Pick<TrialBalanceLine, "kind" | "bankAccountId" | "directorUserId"> {
  const name = words(accountName);
  const none = { bankAccountId: null, directorUserId: null };
  const bySign = { kind: (debitMinusCredit >= 0 ? "other_asset" : "other_liability") as OpeningBalanceLineKind, ...none };

  const bank = context.bankAccounts.filter((b) => {
    const own = words(b.name);
    return own.length > 0 && (hasAny(name, [own]) || (name.length > 3 && hasAny(own, [name])));
  });
  if (bank.length === 1) return { kind: "bank", bankAccountId: bank[0].id, directorUserId: null };

  if (hasAny(name, ["director", "directors"]) && hasAny(name, ["loan", "loans", "current account"])) {
    const director = context.directors.filter((d) => {
      const parts = words(d.name).split(" ").filter((p) => p.length > 2 && p !== "director");
      return parts.length > 0 && hasAny(name, parts);
    });
    // With one director there's no one else it could be.
    const only = director.length === 1 ? director[0] : context.directors.length === 1 ? context.directors[0] : null;
    return { kind: "director_loan", bankAccountId: null, directorUserId: only?.id ?? null };
  }
  // The year's depreciation charge is an expense; what has built up against the assets is not.
  if (hasAny(name, ["accumulated depreciation", "fixed asset", "fixed assets", "equipment", "computer", "computers", "furniture", "fixtures", "motor vehicle", "motor vehicles", "plant and machinery"])) {
    return { kind: "fixed_assets", ...none };
  }
  if (hasAny(name, ["retained earnings", "retained profit", "retained profits", "profit and loss reserve", "p&l reserve", "profit & loss reserve", "profit and loss account"])) {
    return { kind: "retained_earnings", ...none };
  }
  if (hasAny(name, ["share capital", "ordinary shares", "called up share capital"])) return { kind: "share_capital", ...none };
  if (hasAny(name, ["corporation tax"])) return { kind: "corporation_tax", ...none };
  if (hasAny(name, ["vat"])) return { kind: "vat", ...none };
  if (hasAny(name, ["paye", "national insurance", "nic", "nics"])) return { kind: "paye", ...none };
  if (hasAny(name, ["debtors", "debtor", "accounts receivable", "trade receivables"])) return { kind: "debtors", ...none };
  if (hasAny(name, ["creditors", "creditor", "accounts payable", "trade payables", "accruals", "accrued"])) {
    return { kind: "creditors", ...none };
  }
  // Dividends paid come out of retained earnings, so they lower the opening reserves. One the
  // company owes is a liability, and one it receives is income.
  if (hasAny(name, ["dividend", "dividends"])) {
    if (hasAny(name, ["payable", "due", "unpaid", "owed", "owing"])) return { kind: "other_liability", ...none };
    if (hasAny(name, ["received", "receivable", "income"])) {
      return { kind: hasAny(name, ["receivable"]) ? "other_asset" : "profit_and_loss", ...none };
    }
    return { kind: "retained_earnings", ...none };
  }
  // Charges and interest on the bank account are costs, not the account.
  if (hasAny(name, ["bank charges", "bank fees", "bank interest"])) return { kind: "profit_and_loss", ...none };
  // Anything that sounds like the balance sheet is kept aside, so a guess can't change the reserves.
  if (hasAny(name, BALANCE_SHEET)) return bySign;
  if (hasAny(name, ["bank", "current account", "savings", "savings account", "deposit account", "cash at bank"])) {
    const only = context.bankAccounts.length === 1 ? context.bankAccounts[0].id : null;
    return { kind: "bank", bankAccountId: only, directorUserId: null };
  }
  if (hasAny(name, PROFIT_AND_LOSS) || name === "current year earnings") return { kind: "profit_and_loss", ...none };
  return bySign;
}

/**
 * The lines of a trial balance CSV. Finds the header row under any title
 * rows, reads Debit and Credit (year-to-date ones first) or one signed
 * Balance column, and drops totals and empty lines.
 */
export function parseTrialBalance(csvText: string, context: TrialBalanceContext): ParsedTrialBalance {
  const table = parseCsv(csvText);
  const headerIndex = table.slice(0, 20).findIndex((row) => {
    const h = row.map(normaliseHeader);
    return (find(h, DEBIT) >= 0 && find(h, CREDIT) >= 0) || find(h, BALANCE) >= 0;
  });
  if (headerIndex < 0) {
    return { ok: false, error: "Couldn't find Debit and Credit columns. Export the trial balance as a CSV with them." };
  }
  const headers = table[headerIndex].map(normaliseHeader);
  const debitCol = find(headers, DEBIT);
  const creditCol = find(headers, CREDIT);
  const balanceCol = debitCol < 0 || creditCol < 0 ? find(headers, BALANCE) : -1;
  // QuickBooks leaves the account column's header blank.
  let accountCol = find(headers, ACCOUNT);
  if (accountCol < 0) accountCol = headers.findIndex((h) => h === "");
  if (accountCol < 0) accountCol = 0;
  const codeCol = find(headers, CODE);

  const lines: TrialBalanceLine[] = [];
  for (let i = headerIndex + 1; i < table.length; i++) {
    const cells = table[i];
    const accountName = (cells[accountCol] ?? "").trim();
    if (!accountName || /^total\b/i.test(accountName)) continue;
    let net: number | null;
    if (balanceCol >= 0) {
      net = trialBalanceAmount(cells[balanceCol]);
    } else {
      const debit = columnAmount(cells[debitCol]);
      const credit = columnAmount(cells[creditCol]);
      // Signs kept: a negative credit (a reversal, often written in brackets) is a debit.
      net = debit == null || credit == null ? null : debit - credit;
    }
    if (net == null) {
      return { ok: false, error: `Row ${i + 1} (${accountName}) has an amount Alfa can't read.` };
    }
    if (net === 0) continue;
    lines.push({
      row: i + 1,
      accountName,
      accountCode: codeCol >= 0 ? (cells[codeCol] ?? "").trim() || null : null,
      debitPence: net > 0 ? net : 0,
      creditPence: net < 0 ? -net : 0,
      ...classifyAccount(accountName, net, context),
    });
  }
  if (lines.length === 0) return { ok: false, error: "The trial balance has no lines with amounts." };
  return { ok: true, lines, asAtInFile: titleDate(table.slice(0, headerIndex)) };
}

export interface TrialBalanceSummary {
  debitPence: number;
  creditPence: number;
  balanced: boolean;
  /** Retained earnings plus the profit and loss lines: a credit is a reserve. */
  reservesPence: number;
  /** Signed as director_loan_entries: positive when the company owes the director. */
  directorBalances: { userId: string; pence: number }[];
  /** Debit balances are money in the account. */
  bankBalances: { bankAccountId: string; pence: number }[];
  debtorsPence: number;
  /** Lines that need a bank account or a director before they can be saved. */
  unassigned: TrialBalanceLine[];
  /**
   * Lines Alfa couldn't place, kept as another asset or liability and so left
   * out of the reserves. An income or expense among them would overstate or
   * understate the reserves, so the review screen lists them.
   */
  unplaced: TrialBalanceLine[];
}

export function summariseTrialBalance(lines: readonly TrialBalanceLine[]): TrialBalanceSummary {
  const credit = (l: TrialBalanceLine) => l.creditPence - l.debitPence;
  const total = (filter: (l: TrialBalanceLine) => boolean, value: (l: TrialBalanceLine) => number) =>
    lines.filter(filter).reduce((a, l) => a + value(l), 0);
  const grouped = (kind: "director_loan" | "bank", key: (l: TrialBalanceLine) => string | null, value: (l: TrialBalanceLine) => number) => {
    const map = new Map<string, number>();
    for (const l of lines) {
      const id = l.kind === kind ? key(l) : null;
      if (id) map.set(id, (map.get(id) ?? 0) + value(l));
    }
    return [...map];
  };
  const debitPence = total(() => true, (l) => l.debitPence);
  const creditPence = total(() => true, (l) => l.creditPence);
  return {
    debitPence,
    creditPence,
    balanced: debitPence === creditPence,
    reservesPence: total((l) => l.kind === "retained_earnings" || l.kind === "profit_and_loss", credit),
    directorBalances: grouped("director_loan", (l) => l.directorUserId, credit).map(([userId, pence]) => ({ userId, pence })),
    bankBalances: grouped("bank", (l) => l.bankAccountId, (l) => -credit(l)).map(([bankAccountId, pence]) => ({
      bankAccountId,
      pence,
    })),
    debtorsPence: total((l) => l.kind === "debtors", (l) => -credit(l)),
    unassigned: lines.filter(
      (l) => (l.kind === "bank" && !l.bankAccountId) || (l.kind === "director_loan" && !l.directorUserId),
    ),
    unplaced: lines.filter((l) => l.kind === "other_asset" || l.kind === "other_liability"),
  };
}

/** A choice made on the review screen for one line, matched by its row in the file. */
export interface LineChoice {
  row: number;
  kind: OpeningBalanceLineKind;
  bankAccountId: string | null;
  directorUserId: string | null;
}

/**
 * The file's lines with the review screen's choices applied. Choices naming
 * a bank account or director the company doesn't have are ignored.
 */
export function applyLineChoices(
  lines: readonly TrialBalanceLine[],
  choices: readonly LineChoice[],
  context: TrialBalanceContext,
): TrialBalanceLine[] {
  const byRow = new Map(choices.map((c) => [c.row, c]));
  const banks = new Set(context.bankAccounts.map((b) => b.id));
  const directors = new Set(context.directors.map((d) => d.id));
  return lines.map((line) => {
    const choice = byRow.get(line.row);
    if (!choice || !isOpeningLineKind(choice.kind)) return line;
    return {
      ...line,
      kind: choice.kind,
      bankAccountId: choice.kind === "bank" && choice.bankAccountId && banks.has(choice.bankAccountId) ? choice.bankAccountId : null,
      directorUserId:
        choice.kind === "director_loan" && choice.directorUserId && directors.has(choice.directorUserId)
          ? choice.directorUserId
          : null,
    };
  });
}
