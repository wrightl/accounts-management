import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  bankAccounts,
  bankTransactions,
  clients,
  companies,
  creditNoteLineItems,
  creditNotes,
  directorLoanEntries,
  expenseReceipts,
  expenses,
  invoices,
  orderLineItems,
  orderPaymentMilestones,
  orders,
  quoteLineItems,
  quotes,
  reconciliationMatches,
  recurringInvoices,
  reimbursementItems,
  reimbursements,
  users,
} from "@/db/schema";
import type { RecordScope } from "@/lib/accountant/record-scope";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));

const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherId: string;
let directorId: string;
let clientId: string;
let accountId: string;

type Json = Record<string, unknown> & { [key: string]: never };

async function run(name: string, input: Record<string, unknown> = {}, scope: RecordScope = "all", company = companyId) {
  const tool = ASSISTANT_TOOLS.find((t) => t.name === name)!;
  // Through JSON, as an assistant receives it.
  const result = await tool.execute(
    { companyId: company, recordScope: scope, sources: [] },
    tool.inputSchema.parse(input),
  );
  return JSON.parse(JSON.stringify(result)) as Json;
}
const field = (rows: unknown, key: string) => (rows as Record<string, unknown>[]).map((r) => r[key]);

async function addExpense(values: Partial<typeof expenses.$inferInsert> & { amountPence: number }, company = companyId) {
  const [row] = await db
    .insert(expenses)
    .values({ companyId: company, description: "Train", category: "Travel", spentAt: "2026-05-01", ...values })
    .returning();
  return row!;
}

async function addRun(
  values: Partial<typeof reimbursements.$inferInsert> & { totalPence: number },
  expenseIds: string[],
  company = companyId,
) {
  const [row] = await db
    .insert(reimbursements)
    .values({ companyId: company, payeeUserId: directorId, ...values })
    .returning();
  if (expenseIds.length) {
    await db.insert(reimbursementItems).values(expenseIds.map((expenseId) => ({ reimbursementId: row!.id, expenseId })));
  }
  return row!;
}

async function addPayment(bankAccountId: string, amountPence: number, counterparty: string, bookedAt = "2026-06-01") {
  const [row] = await db
    .insert(bankTransactions)
    .values({ bankAccountId, bookedAt, amountPence, counterparty, externalId: `${counterparty}-${amountPence}-${bookedAt}` })
    .returning();
  return row!;
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Alpha Ltd", slug: "alpha" })).id;
  otherId = (await seedCompany(db, { name: "Beta Ltd", slug: "beta" })).id;
  const [director] = await db
    .insert(users)
    .values({ clerkUserId: "u1", email: "sam@example.com", name: "Sam Director", role: "admin", companyId })
    .returning();
  directorId = director!.id;
  const [client] = await db.insert(clients).values({ companyId, name: "Jo", companyName: "Acme" }).returning();
  clientId = client!.id;
  const [account] = await db.insert(bankAccounts).values({ companyId, name: "Main", provider: "starling" }).returning();
  accountId = account!.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("reimbursements through the assistant", () => {
  async function paidRun() {
    const training = await addExpense({
      amountPence: 30_000,
      description: "Training",
      category: "Training",
      status: "reimbursed",
      paidByUserId: directorId,
    });
    const train = await addExpense({ amountPence: 5_000, status: "reimbursed", paidByUserId: directorId });
    // Late evening in UTC is the next day in UK summer time.
    const paid = await addRun(
      { totalPence: 36_000, status: "paid", paidAt: new Date("2026-05-31T23:30:00Z"), reference: "MAY EXP" },
      [training.id, train.id],
    );
    const tx = await addPayment(accountId, -36_000, "Sam Director");
    await db.insert(reconciliationMatches).values({
      bankTransactionId: tx.id,
      matchType: "reimbursement",
      reimbursementId: paid.id,
      confirmed: true,
    });
    return { paid, training, train };
  }

  it("lists them with who was paid, the UK date and the total of all matches", async () => {
    await paidRun();
    await addRun({ totalPence: 1_000 }, []);
    const all = await run("search_reimbursements");
    expect(all).toMatchObject({ count: 2, page: 1, pages: 1, total: "£370.00" });
    const paid = await run("search_reimbursements", { status: "paid", text: "sam" });
    expect(paid.reimbursements).toEqual([
      {
        reference: "REIMB-0001",
        paidTo: "Sam Director",
        status: "paid",
        amount: "£360.00",
        paidOn: "2026-06-01",
        plannedFor: null,
        paymentReference: "MAY EXP",
      },
    ]);
  });

  it("shows the expenses on one, the bank payment, and any amount they don't explain", async () => {
    const { paid } = await paidRun();
    const one = await run("get_reimbursement", { reference: "reimb-1" });
    expect(field(one.expenses, "reference")).toEqual(["EXP-0001", "EXP-0002"]);
    expect(one).toMatchObject({
      amount: "£360.00",
      expensesTotal: "£350.00",
      difference: "£10.00 isn't explained by the expenses listed",
      bankPayment: { date: "2026-06-01", payee: "Sam Director", amount: "-£360.00" },
      openInAlfa: `/reimbursements/${paid.id}`,
    });
  });

  it("shows an accountant paid runs only, on the run and on its expenses", async () => {
    const claim = await addExpense({ amountPence: 2_000, status: "reimbursable", paidByUserId: directorId });
    await addRun({ totalPence: 2_000 }, [claim.id]);
    expect(await run("search_reimbursements", {}, "pack")).toMatchObject({ count: 0, reimbursements: [] });
    expect(await run("get_reimbursement", { reference: "REIMB-0001" }, "pack")).toHaveProperty("error");
    expect((await run("get_expense", { reference: "EXP-0001" }, "pack")).reimbursement).toBeNull();
    expect(field((await run("search_expenses", {}, "pack")).expenses, "reimbursement")).toEqual([null]);
    expect(field((await run("search_expenses")).expenses, "reimbursement")).toEqual(["REIMB-0001"]);
  });

  it("never reads another company's, even with the same reference", async () => {
    await paidRun();
    expect(await run("search_reimbursements", {}, "all", otherId)).toMatchObject({ count: 0 });
    expect(await run("get_reimbursement", { reference: "REIMB-0001" }, "all", otherId)).toHaveProperty("error");
    expect(await run("get_expense", { reference: "EXP-0001" }, "all", otherId)).toHaveProperty("error");
  });
});

describe("expenses through the assistant", () => {
  it("filters by status, payer, dates and reference, and totals every match", async () => {
    await addExpense({ amountPence: 1_000, status: "company_paid" });
    await addExpense({ amountPence: 2_000, status: "reimbursable", paidByUserId: directorId, spentAt: "2026-05-02" });
    await addExpense({ amountPence: 3_000, status: "reimbursable", paidByUserId: directorId, spentAt: "2026-07-01" });
    const owed = await run("search_expenses", { status: "reimbursable", paidBy: "sam", to: "2026-06-30" });
    expect(owed).toMatchObject({ count: 1, totalIncludingVat: "£20.00" });
    expect(owed.expenses).toEqual([
      {
        reference: "EXP-0002",
        date: "2026-05-02",
        description: "Train",
        category: "Travel",
        amount: "£20.00",
        status: "Reimbursable",
        paidBy: "Sam Director",
        reimbursement: null,
      },
    ]);
    expect(field((await run("search_expenses", { text: "EXP-0003" })).expenses, "amount")).toEqual(["£30.00"]);
    // Largest first unless asked for newest.
    expect(field((await run("search_expenses")).expenses, "reference")).toEqual(["EXP-0003", "EXP-0002", "EXP-0001"]);
  });

  it("leaves pending ones out unless a founder asks for them, and never shows them to an accountant", async () => {
    await addExpense({ amountPence: 1_000, status: "pending" });
    expect(await run("search_expenses")).toMatchObject({ count: 0 });
    expect(await run("search_expenses", { status: "pending" })).toMatchObject({ count: 1 });
    expect(await run("search_expenses", { status: "pending" }, "pack")).toMatchObject({ count: 0 });
    expect(await run("get_expense", { reference: "EXP-0001" }, "pack")).toHaveProperty("error");
  });

  it("pages through a long list without repeating or missing any", async () => {
    await db.insert(expenses).values(
      Array.from({ length: 30 }, (_, i) => ({
        companyId,
        description: `Item ${i}`,
        category: "Office" as const,
        spentAt: "2026-05-01",
        amountPence: 100,
        status: "recorded" as const,
      })),
    );
    const first = await run("search_expenses");
    const second = await run("search_expenses", { page: 2 });
    expect(first).toMatchObject({ count: 30, pages: 2, totalIncludingVat: "£30.00" });
    const refs = [...field(first.expenses, "reference"), ...field(second.expenses, "reference")];
    expect(refs).toHaveLength(30);
    expect(new Set(refs).size).toBe(30);
  });

  it("gives an accountant a note only when it was shared", async () => {
    const e = await addExpense({ amountPence: 1_000, status: "recorded", notes: "Ask Lou", clientId });
    await db.insert(expenseReceipts).values({ expenseId: e.id, blobPath: "private/path", filename: "ticket.pdf" });
    const own = await run("get_expense", { reference: "1" });
    expect(own).toMatchObject({ note: "Ask Lou", client: "Acme", receipts: ["ticket.pdf"], bankPayment: null });
    expect(JSON.stringify(own)).not.toContain("private/path");
    expect((await run("get_expense", { reference: "1" }, "pack")).note).toBeNull();
    await db.update(expenses).set({ noteSharedWithAccountant: true }).where(eq(expenses.id, e.id));
    expect((await run("get_expense", { reference: "1" }, "pack")).note).toBe("Ask Lou");
  });
});

describe("bank payments through the assistant", () => {
  it("lists each payment and what it's matched to, and finds the unmatched ones", async () => {
    const expense = await addExpense({ amountPence: 4_000, status: "company_paid", description: "Laptop stand" });
    const matched = await addPayment(accountId, -4_000, "Shop");
    const suggested = await addPayment(accountId, -4_000, "Shop two", "2026-06-02");
    await addPayment(accountId, 9_000, "Payer", "2026-06-03");
    await db.insert(reconciliationMatches).values([
      { bankTransactionId: matched.id, matchType: "expense", expenseId: expense.id, confirmed: true },
      { bankTransactionId: suggested.id, matchType: "expense", expenseId: expense.id, confirmed: false },
    ]);
    const all = await run("search_bank_payments");
    expect(all).toMatchObject({ count: 3, moneyOut: "£80.00", moneyIn: "£90.00" });
    expect(field(all.payments, "matchedTo")).toEqual([null, null, "Laptop stand"]);
    expect(field(all.payments, "suggestedMatch")).toEqual([null, "Laptop stand", null]);

    const open = await run("search_bank_payments", { matched: false, direction: "out" });
    expect(open).toMatchObject({ count: 1, moneyOut: "£40.00", moneyIn: "£0.00" });
    expect(field(open.payments, "payee")).toEqual(["Shop two"]);
    expect(await run("search_bank_payments", { text: "shop", to: "2026-06-01" })).toMatchObject({ count: 1 });

    // A suggestion is the team's unfinished work.
    expect(field((await run("search_bank_payments", {}, "pack")).payments, "suggestedMatch")).toEqual([null, null, null]);
    expect(await run("search_bank_payments", {}, "all", otherId)).toMatchObject({ count: 0, moneyOut: "£0.00" });
  });
});

describe("director's loans through the assistant", () => {
  it("shows what makes up each balance, the entries and the opening balances", async () => {
    await db
      .update(companies)
      .set({ openingBalancesAsAt: "2026-03-31", openingReservesPence: 500_000 })
      .where(eq(companies.id, companyId));
    await db.insert(directorLoanEntries).values([
      { companyId, directorUserId: directorId, kind: "opening", entryDate: "2026-03-31", amountPence: -20_000 },
      { companyId, directorUserId: directorId, kind: "paid_in", entryDate: "2026-06-01", amountPence: 15_000, description: "Repaid" },
    ]);
    await addExpense({ amountPence: 1_000, status: "reimbursable", paidByUserId: directorId });
    const loans = await run("directors_loans");
    expect(loans.directors).toMatchObject([
      {
        director: "Sam Director",
        balance: "-£40.00",
        madeUpOf: {
          openingBalance: "-£200.00",
          expensesPaidPersonally: "£10.00",
          reimbursed: "£0.00",
          tookOut: "£0.00",
          paidIn: "£150.00",
        },
      },
    ]);
    expect(loans.basis).toContain("opening balances");
    expect(await run("directors_loan_entries")).toMatchObject({
      count: 1,
      entries: [{ date: "2026-06-01", what: "Director paid money in", amount: "£150.00", description: "Repaid" }],
    });
    expect(await run("directors_loan_entries", {}, "all", otherId)).toMatchObject({ count: 0 });
    expect((await run("reserves_and_corporation_tax")).openingBalances).toEqual({
      asAt: "2026-03-31",
      retainedEarnings: "£5,000.00",
    });
  });
});

describe("sales records through the assistant", () => {
  const amounts = { netPence: 10_000, vatPence: 2_000, grossPence: 12_000 };
  const line = { description: "Workshop", quantity: 1, unitPricePence: 10_000, vatRate: 20, position: 0 };

  it("finds and opens quotes and orders", async () => {
    const [quote] = await db
      .insert(quotes)
      .values({ companyId, number: "Q-1", clientId, status: "accepted", acceptedAt: new Date("2026-06-01T23:30:00Z"), ...amounts })
      .returning();
    await db.insert(quoteLineItems).values({ quoteId: quote!.id, ...line });
    const [order] = await db
      .insert(orders)
      .values({ companyId, number: "O-1", clientId, quoteId: quote!.id, status: "active", ...amounts })
      .returning();
    await db.insert(orders).values({ companyId, number: "O-2", clientId, status: "cancelled", ...amounts });
    await db.insert(orderLineItems).values({ orderId: order!.id, ...line });
    await db.insert(orderPaymentMilestones).values([
      { orderId: order!.id, label: "Deposit", percentBasisPoints: 2_500, dueInDays: 7, position: 0 },
      { orderId: order!.id, label: "Rest", amountPence: 9_000, dueDate: "2026-09-01", position: 1 },
    ]);

    expect(await run("search_quotes", { text: "acme", status: "accepted" })).toMatchObject({ count: 1 });
    expect(await run("search_quotes", { text: "nobody" })).toMatchObject({ count: 0 });
    expect(await run("get_quote", { number: " q-1 " })).toMatchObject({
      client: "Acme",
      acceptedOn: "2026-06-02",
      total: "£120.00",
      lines: [{ description: "Workshop", unitPrice: "£100.00", vatRate: "20%" }],
    });

    expect(await run("search_orders", { text: "O-" })).toMatchObject({ count: 2, totalWithoutCancelled: "£120.00" });
    expect(await run("search_orders", { status: "cancelled" })).toMatchObject({ count: 1 });
    expect(await run("get_order", { number: "O-1" })).toMatchObject({
      quote: "Q-1",
      leftToInvoice: "£120.00",
      paymentSchedule: [
        { label: "Deposit", amount: "25%", due: "7 days after invoicing" },
        { label: "Rest", amount: "£90.00", due: "2026-09-01" },
      ],
    });
    for (const [tool, number] of [["get_quote", "Q-1"], ["get_order", "O-1"]] as const) {
      expect(await run(tool, { number }, "all", otherId)).toHaveProperty("error");
    }
  });

  it("finds and opens credit notes and recurring invoices", async () => {
    const [invoice] = await db
      .insert(invoices)
      .values({ companyId, number: "INV-7", clientId, status: "sent", issueDate: "2026-05-01", dueDate: "2026-06-01", ...amounts })
      .returning();
    const [note] = await db
      .insert(creditNotes)
      .values({
        companyId,
        invoiceId: invoice!.id,
        clientId,
        number: "CN-1",
        status: "issued",
        issueDate: "2026-05-10",
        reason: "Day cancelled",
        netPence: 10_000,
        vatPence: 2_000,
        grossPence: 12_000,
        netMinor: 10_000,
        vatMinor: 2_000,
        grossMinor: 12_000,
      })
      .returning();
    await db.insert(creditNoteLineItems).values({ creditNoteId: note!.id, ...line });
    await db.insert(recurringInvoices).values({
      companyId,
      clientId,
      name: "Retainer",
      dayOfMonth: 1,
      enabled: true,
      nextRunOn: "2027-01-01",
      lineTemplate: [line],
    });

    expect(await run("search_credit_notes", { text: "inv-7" }, "pack")).toMatchObject({
      count: 1,
      totalWithoutVoid: "£120.00",
    });
    expect(await run("search_credit_notes", { status: "void" })).toMatchObject({ count: 0 });
    expect(await run("get_credit_note", { number: "cn-1" }, "pack")).toMatchObject({
      invoice: "INV-7",
      reason: "Day cancelled",
      total: "£120.00",
      refunded: "£0.00",
    });
    expect(await run("get_credit_note", { number: "CN-1" }, "all", otherId)).toHaveProperty("error");
    expect((await run("recurring_invoices")).schedules).toMatchObject([
      { name: "Retainer", client: "Acme", nextInvoice: "2027-01-01", amountBeforeVat: "£100.00" },
    ]);
    expect(await run("recurring_invoices", {}, "all", otherId)).toMatchObject({ count: 0 });
  });
});
