import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  companies,
  directorLoanEntries,
  openingBalanceLines,
  users,
} from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { importTrialBalance, previewTrialBalance } from "@/actions/trial-balance";
import { saveOpeningBalances } from "@/actions/ledger";
import { addDays } from "@/lib/ledger/corporation-tax";
import { financialYearStartDate, todayIsoDate } from "@/lib/dates";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_tb", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "ada@example.com" },
    firstName: "Ada",
    lastName: "Director",
    publicMetadata: {},
  })),
}));

const today = todayIsoDate();
const FY_END_MONTH = ((Number(today.slice(5, 7)) - 3 + 12) % 12) + 1;
const lastYearEnd = addDays(financialYearStartDate(FY_END_MONTH, today), -1);
const xero = readFileSync(join(__dirname, "../fixtures/imports/xero-trial-balance.csv"), "utf8");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let userId: string;
let bankId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { financialYearEndMonth: FY_END_MONTH })).id;
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_tb", email: "ada@example.com", name: "Ada Director", role: "admin" })
    .returning();
  userId = user.id;
  const [bank] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Starling Business", provider: "starling" })
    .returning();
  bankId = bank.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function form(csv: string, asAt = lastYearEnd, choices: unknown[] = []) {
  const f = new FormData();
  f.set("csv", new File([csv], "tb.csv", { type: "text/csv" }));
  f.set("asAt", asAt);
  f.set("choices", JSON.stringify(choices));
  return f;
}

describe("importing a trial balance", () => {
  it("previews the lines with what each goes to", async () => {
    const preview = await previewTrialBalance(form(xero));
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.summary).toMatchObject({ balanced: true, reservesPence: 950_000, unassigned: [] });
    expect(preview.context.bankAccounts).toEqual([{ id: bankId, name: "Starling Business" }]);
    expect(await db.select().from(openingBalanceLines)).toEqual([]);
  });

  it("sets reserves, the director's loan and the bank balance, and keeps every line", async () => {
    expect(await importTrialBalance(form(xero))).toMatchObject({ ok: true });

    const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
    expect(company).toMatchObject({ openingBalancesAsAt: lastYearEnd, openingReservesPence: 950_000 });
    const loans = await db
      .select()
      .from(directorLoanEntries)
      .where(and(eq(directorLoanEntries.companyId, companyId), eq(directorLoanEntries.kind, "opening")));
    expect(loans).toMatchObject([{ directorUserId: userId, amountPence: 100_000, entryDate: lastYearEnd }]);
    const [bank] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, bankId));
    expect(bank).toMatchObject({ openingBalancePence: 980_000, openingBalanceDate: lastYearEnd });

    const lines = await db.select().from(openingBalanceLines).where(eq(openingBalanceLines.companyId, companyId));
    expect(lines).toHaveLength(14);
    expect(lines.find((l) => l.kind === "corporation_tax")).toMatchObject({ creditPence: 200_000, asAt: lastYearEnd });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "ledger.trial_balance_imported"));
    expect(audit).toBeTruthy();
  });

  it("replaces an earlier import rather than adding to it", async () => {
    await importTrialBalance(form(xero));
    await importTrialBalance(form(xero));
    expect(await db.select().from(openingBalanceLines)).toHaveLength(14);
    expect(
      await db.select().from(directorLoanEntries).where(eq(directorLoanEntries.kind, "opening")),
    ).toHaveLength(1);
  });

  it("clears a bank balance the last import set when the new file leaves that account out", async () => {
    const [savings] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Savings Pot", provider: "generic" })
      .returning();
    const withSavings = xero.replace(
      "Accounts Receivable (610)",
      'Savings Pot (091),,,"0.00",\nAccounts Receivable (610)',
    );
    // A first import with a savings line: 500 into savings, 500 less in the current account.
    const first = withSavings
      .replace("Savings Pot (091),,,\"0.00\",", "Savings Pot (091),,,500.00,")
      .replace('"1,200.00",,"9,800.00"', '"1,200.00",,"9,300.00"');
    const preview = await previewTrialBalance(form(first));
    if (!preview.ok) throw new Error(preview.error);
    const current = preview.lines.find((l) => l.accountName.startsWith("Business Current"))!;
    const choices = [{ row: current.row, kind: "bank", bankAccountId: bankId, directorUserId: null }];
    expect(await importTrialBalance(form(first, lastYearEnd, choices))).toMatchObject({ ok: true });
    const [afterFirst] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, savings.id));
    expect(afterFirst).toMatchObject({ openingBalancePence: 50_000, openingBalanceDate: lastYearEnd });

    // The second file has no savings line at all.
    const second = await previewTrialBalance(form(xero));
    if (!second.ok) throw new Error(second.error);
    const currentAgain = second.lines.find((l) => l.accountName.startsWith("Business Current"))!;
    expect(
      await importTrialBalance(
        form(xero, lastYearEnd, [{ row: currentAgain.row, kind: "bank", bankAccountId: bankId, directorUserId: null }]),
      ),
    ).toMatchObject({ ok: true });
    const [afterSecond] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, savings.id));
    expect(afterSecond).toMatchObject({ openingBalancePence: null, openingBalanceDate: null });
    const [main] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, bankId));
    expect(main.openingBalancePence).toBe(980_000);
  });

  it("is cleared when the opening balances form changes the position it set", async () => {
    const preview = await previewTrialBalance(form(xero));
    if (!preview.ok) throw new Error(preview.error);
    const current = preview.lines.find((l) => l.accountName.startsWith("Business Current"))!;
    const choices = [{ row: current.row, kind: "bank", bankAccountId: bankId, directorUserId: null }];
    expect(await importTrialBalance(form(xero, lastYearEnd, choices))).toMatchObject({ ok: true });

    const opening = (reservesPounds: string, associated = "0") => {
      const f = new FormData();
      f.set("openingBalancesAsAt", lastYearEnd);
      f.set("openingReservesPounds", reservesPounds);
      f.set("associatedCompanies", associated);
      f.set(`opening_${userId}`, "1000.00");
      return f;
    };
    // Saving the same position, here to change the associated companies, keeps the import.
    expect(await saveOpeningBalances(opening("9500.00", "1"))).toMatchObject({ ok: true });
    expect(await db.select().from(openingBalanceLines)).toHaveLength(14);

    // New reserves mean the stored lines no longer describe the books.
    expect(await saveOpeningBalances(opening("8000.00"))).toMatchObject({ ok: true });
    expect(await db.select().from(openingBalanceLines)).toEqual([]);
    const [bank] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, bankId));
    expect(bank).toMatchObject({ openingBalancePence: null, openingBalanceDate: null });
  });

  it("applies the review screen's choices but not another company's bank account", async () => {
    const other = await seedCompany(db, { name: "Other" });
    const [otherBank] = await db
      .insert(bankAccounts)
      .values({ companyId: other.id, name: "Their bank", provider: "generic" })
      .returning();
    const preview = await previewTrialBalance(form(xero));
    if (!preview.ok) throw new Error(preview.error);
    const bankLine = preview.lines.find((l) => l.kind === "bank")!;
    const result = await importTrialBalance(
      form(xero, lastYearEnd, [{ row: bankLine.row, kind: "bank", bankAccountId: otherBank.id, directorUserId: null }]),
    );
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Choose the bank account") });
    const [theirs] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, otherBank.id));
    expect(theirs.openingBalancePence).toBeNull();
  });

  it("refuses a trial balance that doesn't balance, or a date that isn't a year end", async () => {
    const unbalanced = xero.replace('"1,200.00",,"9,800.00"', '"1,200.00",,"9,801.00"');
    expect(await importTrialBalance(form(unbalanced))).toMatchObject({ ok: false });
    expect(await importTrialBalance(form(xero, addDays(lastYearEnd, -10)))).toMatchObject({ ok: false });
    expect(await db.select().from(openingBalanceLines)).toEqual([]);
  });

  it("is only for people who can set opening balances, at limited companies", async () => {
    await db.update(users).set({ role: "user" }).where(eq(users.id, userId));
    expect(await importTrialBalance(form(xero))).toMatchObject({ ok: false });
    await db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
    await db.update(companies).set({ entityType: "sole_trader" }).where(eq(companies.id, companyId));
    expect(await importTrialBalance(form(xero))).toMatchObject({ ok: false });
    expect(await db.select().from(openingBalanceLines)).toEqual([]);
  });
});
