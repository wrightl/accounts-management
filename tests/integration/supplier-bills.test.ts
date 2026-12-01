import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  bankTransactions,
  companies,
  expenses,
  reconciliationMatches,
  users,
} from "@/db/schema";
import { createExpense, markExpensePaid, updateExpense } from "@/actions/expenses";
import { linkExpenseToBankTx, listExpenseCandidatesForBankTx } from "@/lib/bank/expense-link";
import { getForecastInputs } from "@/lib/forecast/queries";
import { todayIsoDate } from "@/lib/dates";
import { addDays } from "@/lib/ledger/corporation-tax";
import { loadYearEndData } from "@/lib/year-end/data";
import { deriveFigures } from "@/lib/year-end/figures";
import { prepareYearEndPack } from "@/lib/year-end/pack";
import { TAB } from "@/lib/year-end/workbook";
import { seedCompany } from "@/lib/test/seed-company";
import { allText, findSheet, LTD_YEAR, seedYearEnd } from "./year-end-fixture";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T,>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_1", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@example.com" },
    firstName: "Sam",
    lastName: "Owner",
    publicMetadata: {},
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let accountId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db);
  companyId = company.id;
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_1",
    email: "owner@example.com",
    name: "Sam",
    role: "admin",
  });
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Current", provider: "starling" })
    .returning();
  accountId = account.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function billForm(values: Record<string, string> = {}) {
  const f = new FormData();
  f.set("description", "Acme Hosting invoice 1042");
  f.set("spentAt", "2026-04-03");
  f.set("amountPounds", "240.00");
  f.set("status", "unpaid");
  f.set("dueDate", "2026-05-03");
  f.set("vatRate", "0");
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}

async function bill(values: Partial<typeof expenses.$inferInsert> = {}) {
  const [row] = await db
    .insert(expenses)
    .values({
      companyId,
      description: "Acme Hosting",
      spentAt: "2026-04-03",
      amountPence: 24_000,
      status: "unpaid",
      dueDate: "2026-05-03",
      ...values,
    })
    .returning();
  return row;
}

async function reload(id: string) {
  const [row] = await db.select().from(expenses).where(eq(expenses.id, id));
  return row;
}

let txSeq = 0;
async function debit(bookedAt: string, amountPence: number) {
  const [tx] = await db
    .insert(bankTransactions)
    .values({ bankAccountId: accountId, externalId: `tx-${++txSeq}`, bookedAt, amountPence, counterparty: "Acme Hosting" })
    .returning();
  return tx;
}

describe("recording a bill", () => {
  it("saves an unpaid bill with its due date and nobody to pay back", async () => {
    const result = await createExpense(billForm({ paidByUserId: "" }));
    expect(result.ok).toBe(true);
    const row = await reload(result.ok ? result.id! : "");
    expect(row).toMatchObject({
      status: "unpaid",
      dueDate: "2026-05-03",
      paidOn: null,
      paidByUserId: null,
      amountPence: 24_000,
    });
  });

  it("refuses a due date before the bill's date", async () => {
    const result = await createExpense(billForm({ dueDate: "2026-04-01" }));
    expect(result).toMatchObject({ ok: false, fieldErrors: { dueDate: expect.any(String) } });
    expect(await db.select().from(expenses)).toHaveLength(0);
  });

  it("refuses an unpaid bill made from a bank payment", async () => {
    const tx = await debit("2026-04-03", -24_000);
    const result = await createExpense(billForm({ bankTransactionId: tx.id }));
    expect(result).toMatchObject({ ok: false, fieldErrors: { status: expect.any(String) } });
  });

  it("keeps the due date once paid, and drops the date paid when it is no longer company paid", async () => {
    const created = await createExpense(billForm());
    const id = created.ok ? created.id! : "";
    const paid = await updateExpense(id, billForm({ status: "company_paid", paidOn: "2026-05-01" }));
    expect(paid.ok).toBe(true);
    expect(await reload(id)).toMatchObject({ status: "company_paid", paidOn: "2026-05-01", dueDate: "2026-05-03" });

    const recorded = await updateExpense(id, billForm({ status: "recorded" }));
    expect(recorded.ok).toBe(true);
    expect(await reload(id)).toMatchObject({ status: "recorded", paidOn: null });
  });
});

describe("markExpensePaid", () => {
  it("marks the bill company paid on the day given, once", async () => {
    const b = await bill();
    expect(await markExpensePaid(b.id, { paidOn: "2026-04-28" })).toMatchObject({ ok: true });
    expect(await reload(b.id)).toMatchObject({ status: "company_paid", paidOn: "2026-04-28" });

    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "expense.mark_paid"));
    expect(audit).toMatchObject({ entityId: b.id, meta: { paidOn: "2026-04-28" } });

    expect(await markExpensePaid(b.id, { paidOn: "2026-04-29" })).toMatchObject({ ok: false });
    expect((await reload(b.id)).paidOn).toBe("2026-04-28");
  });

  it("refuses a date in a locked period, a bad date and another company's bill", async () => {
    const b = await bill();
    await db.update(companies).set({ booksLockedThrough: "2026-04-30" }).where(eq(companies.id, companyId));
    expect(await markExpensePaid(b.id, { paidOn: "2026-04-28" })).toMatchObject({ ok: false });
    expect(await markExpensePaid(b.id, { paidOn: "not a date" })).toMatchObject({ ok: false });

    const other = await seedCompany(db, { name: "Other Ltd" });
    const theirs = await bill({ companyId: other.id });
    expect(await markExpensePaid(theirs.id, { paidOn: "2026-05-02" })).toMatchObject({
      ok: false,
      error: "Expense not found",
    });
    expect((await reload(b.id)).status).toBe("unpaid");
  });
});

describe("paying a bill from the bank", () => {
  it("offers the bill against the payment and settles it on the bank date", async () => {
    const b = await bill();
    const tx = await debit("2026-05-02", -24_000);
    const candidates = await listExpenseCandidatesForBankTx(companyId, tx.id);
    expect(candidates.map((c) => c.expenseId)).toContain(b.id);

    await linkExpenseToBankTx(companyId, { expenseId: b.id, bankTransactionId: tx.id });
    expect(await reload(b.id)).toMatchObject({ status: "company_paid", paidOn: "2026-05-02" });
    const [match] = await db
      .select()
      .from(reconciliationMatches)
      .where(eq(reconciliationMatches.bankTransactionId, tx.id));
    expect(match).toMatchObject({ confirmed: true, expenseId: b.id });
  });
});

describe("the cash forecast", () => {
  it("expects each unpaid bill on its due date, and an overdue one now", async () => {
    const today = todayIsoDate();
    await bill({ description: "Due soon", spentAt: addDays(today, -5), dueDate: addDays(today, 20) });
    await bill({ description: "Overdue", spentAt: addDays(today, -40), dueDate: addDays(today, -10), amountPence: 5_000 });
    await bill({ description: "Already paid", status: "company_paid", spentAt: addDays(today, -5) });

    const inputs = await getForecastInputs(companyId, today);
    const bills = inputs.events.filter((e) => e.kind === "bill");
    expect(bills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Bill: Due soon", date: addDays(today, 20), amountPence: -24_000 }),
        expect.objectContaining({ label: "Bill: Overdue", date: addDays(today, -10), amountPence: -5_000 }),
      ]),
    );
    expect(bills).toHaveLength(2);
    // Not flagged overdue, so "leave out overdue invoices" can't drop a bill.
    expect(bills.every((e) => !e.overdue)).toBe(true);
  });
});

describe("the year-end pack", () => {
  const period = { from: "2026-04-01", to: "2027-03-31" };

  async function soleTrader(basis: "cash" | "accruals") {
    await db
      .update(companies)
      .set({ entityType: "sole_trader", accountingBasis: basis })
      .where(eq(companies.id, companyId));
  }

  it("lists bills owed at the period end as creditors and counts them as costs when dated", async () => {
    const unpaid = await bill({ spentAt: "2027-03-20", dueDate: "2027-04-19" });
    const paidLater = await bill({
      description: "Paid after the year end",
      spentAt: "2027-03-10",
      status: "company_paid",
      paidOn: "2027-04-05",
      amountPence: 3_000,
    });
    await bill({ description: "Paid in the year", spentAt: "2027-01-10", status: "company_paid", paidOn: "2027-02-01", amountPence: 1_000 });

    const figures = deriveFigures(await loadYearEndData(companyId, period));
    expect(figures.creditors.map((c) => [c.expense.id, c.paidOn])).toEqual([
      [paidLater.id, "2027-04-05"],
      [unpaid.id, null],
    ]);
    expect(figures.unpaidBills.map((e) => e.id)).toEqual([unpaid.id]);
    expect(figures.pnl.totalExpensesPence).toBe(24_000 + 3_000 + 1_000);
  });

  it("counts a bill on the cash basis only once it is paid, on the day it was paid", async () => {
    await soleTrader("cash");
    await bill({ spentAt: "2027-03-20" });
    await bill({ description: "Paid by hand", spentAt: "2026-03-20", status: "company_paid", paidOn: "2026-04-10", amountPence: 3_000 });
    await bill({ description: "Paid next year", spentAt: "2027-03-01", status: "company_paid", paidOn: "2027-04-02", amountPence: 1_000 });

    const figures = deriveFigures(await loadYearEndData(companyId, period));
    expect(figures.periodExpenses.map((e) => e.description)).toEqual(["Paid by hand"]);
    expect(figures.pnl.totalExpensesPence).toBe(3_000);
    expect(figures.creditors).toEqual([]);
    expect(figures.unpaidBills).toHaveLength(1);
  });

  it("shows the bills on the year-end position tab", async () => {
    const seeded = await seedYearEnd(db, { entityType: "limited_company", period: LTD_YEAR });
    await db.insert(expenses).values({
      companyId: seeded.companyId,
      description: "Accountancy fee owed",
      spentAt: "2026-03-15",
      dueDate: "2026-04-14",
      amountPence: 60_000,
      status: "unpaid",
    });
    const pack = await prepareYearEndPack({ companyId: seeded.companyId, period: LTD_YEAR, includeVat: false });
    const text = allText(findSheet(pack.workbook.sheets, TAB.position)).join("\n");
    expect(text).toContain("Bills owed to suppliers at the period end");
    expect(text).toContain("Accountancy fee owed");
  });
});
