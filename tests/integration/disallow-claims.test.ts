import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  bankTransactions,
  clients,
  companies,
  expenseReceipts,
  expenses,
  invoiceLineItems,
  invoices,
  reconciliationMatches,
  reimbursementItems,
  reimbursements,
  users,
} from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_1", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "fran@example.com" },
    firstName: "Fran",
    lastName: "Founder",
    publicMetadata: {},
  })),
}));

const { deleteExpense, deleteReceipt, disallowExpenses, restoreExpense, updateExpense, updateExpenseCoverDates } =
  await import("@/actions/expenses");
const { getDirectorLoanAccounts } = await import("@/lib/ledger/queries");
const { getProfitAndLoss, getExpenseByCategory, getVatSummary } = await import("@/lib/reports/queries");
const { listExpensePage, getExpenseDetail } = await import("@/lib/expenses/queries");
const { getReimbursementDetail } = await import("@/lib/reimbursements/queries");
const { holdRebilledExpenses, listRebillableExpenses, RebillChangedError } = await import(
  "@/lib/profitability/queries"
);
const { confirmMatch } = await import("@/lib/bank/queries");
const { acceptReceiptMatchFor } = await import("@/lib/bookkeeper/review");
const { getStorage } = await import("@/lib/storage");
const { listMileageClaimed } = await import("@/lib/expenses/mileage-claimed");
const { loadYearEndData } = await import("@/lib/year-end/data");
const { deriveFigures } = await import("@/lib/year-end/figures");
const { buildWorkbook } = await import("@/lib/year-end/workbook");
const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let fran: string;
let sam: string;

const REASON = "From before the company existed";
const YEAR = { from: "2025-04-01", to: "2026-03-31" };

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Claims Co", entityType: "limited_company", vatRegistered: true }))!.id;
  const people = await db
    .insert(users)
    .values([
      { companyId, clerkUserId: "user_clerk_1", email: "fran@example.com", name: "Fran", role: "admin" },
      { companyId, clerkUserId: "user_clerk_2", email: "sam@example.com", name: "Sam", role: "user" },
    ])
    .returning({ id: users.id });
  [fran, sam] = people.map((p) => p.id) as [string, string];
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function claim(values: Partial<typeof expenses.$inferInsert> = {}) {
  const [row] = await db
    .insert(expenses)
    .values({
      companyId,
      description: "Course",
      category: "Training",
      spentAt: "2025-06-01",
      amountPence: 10_000,
      status: "reimbursable",
      taxCode: "exempt",
      paidByUserId: sam,
      createdByUserId: sam,
      ...values,
    } as typeof expenses.$inferInsert)
    .returning();
  return row!;
}

async function runOf(claims: { id: string; amountPence: number }[], paidOn: string | null) {
  const [run] = await db
    .insert(reimbursements)
    .values({
      companyId,
      payeeUserId: sam,
      status: paidOn ? "paid" : "pending",
      paidAt: paidOn ? new Date(`${paidOn}T12:00:00Z`) : null,
      totalPence: claims.reduce((t, c) => t + c.amountPence, 0),
    })
    .returning();
  await db.insert(reimbursementItems).values(claims.map((c) => ({ reimbursementId: run!.id, expenseId: c.id })));
  if (paidOn) {
    await db.update(expenses).set({ status: "reimbursed" }).where(inArray(expenses.id, claims.map((c) => c.id)));
  }
  return run!;
}

const saved = async (id: string) => (await db.select().from(expenses).where(eq(expenses.id, id)))[0]!;
const disallow = (...ids: string[]) => disallowExpenses({ expenseIds: ids, reason: REASON });
const loan = async (userId = sam) =>
  (await getDirectorLoanAccounts(companyId, "2026-06-01")).directors.find((d) => d.userId === userId)!.balancePence;

describe("a claim already paid back", () => {
  it("becomes money the person owes, and the reimbursement stays as it was", async () => {
    const [bad, good] = [await claim(), await claim({ description: "Train", amountPence: 2_500 })];
    const run = await runOf([bad, good], "2025-08-31");
    expect(await loan()).toBe(0);

    expect(await disallow(bad.id)).toEqual({ ok: true });

    expect(await saved(bad.id)).toMatchObject({
      status: "disallowed",
      disallowedFromStatus: "reimbursed",
      disallowedReason: REASON,
      disallowedByUserId: fran,
    });
    expect(await loan()).toBe(-10_000);
    const detail = (await getReimbursementDetail(companyId, run.id))!;
    expect(detail.reimbursement).toMatchObject({ status: "paid", totalPence: 12_500 });
    expect(detail.disallowedPence).toBe(10_000);
    expect(detail.items).toHaveLength(2);
    expect((await getExpenseDetail(companyId, bad.id))!.disallowedByName).toBe("Fran Founder");

    expect(await restoreExpense(bad.id)).toMatchObject({ ok: true });
    expect(await saved(bad.id)).toMatchObject({ status: "reimbursed", disallowedAt: null, disallowedReason: null });
    expect(await loan()).toBe(0);
    const actions = (await db.select().from(auditLog).where(eq(auditLog.entityId, bad.id))).map((a) => a.action);
    expect(actions.sort()).toEqual(["expense.disallow", "expense.restore"]);
  });

  it("doesn't change today's balance when the opening balances already cover it", async () => {
    const bad = await claim();
    await runOf([bad], "2025-08-31");
    await db.update(companies).set({ openingBalancesAsAt: "2026-03-31" }).where(eq(companies.id, companyId));
    const before = await loan();
    expect(await disallow(bad.id)).toEqual({ ok: true });
    expect(await loan()).toBe(before);
  });
});

describe("a claim not paid back yet", () => {
  it("is no longer owed", async () => {
    const bad = await claim();
    expect(await loan()).toBe(10_000);
    expect(await disallow(bad.id)).toEqual({ ok: true });
    expect(await loan()).toBe(0);
    expect((await saved(bad.id)).disallowedFromStatus).toBe("reimbursable");
  });

  it("comes off an unpaid reimbursement, which is then for the rest", async () => {
    const [bad, good] = [await claim(), await claim({ amountPence: 2_500 })];
    const run = await runOf([bad, good], null);
    const [account] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Main", provider: "manual" } as typeof bankAccounts.$inferInsert)
      .returning();
    const [payment] = await db
      .insert(bankTransactions)
      .values({ bankAccountId: account!.id, externalId: "p1", bookedAt: "2025-09-01", amountPence: -12_500 } as typeof bankTransactions.$inferInsert)
      .returning();
    await db.insert(reconciliationMatches).values({
      bankTransactionId: payment!.id,
      matchType: "reimbursement",
      reimbursementId: run.id,
      confirmed: false,
    });

    expect(await disallow(bad.id)).toEqual({ ok: true });
    const detail = (await getReimbursementDetail(companyId, run.id))!;
    expect(detail.reimbursement.totalPence).toBe(2_500);
    expect(detail.items.map((i) => i.expense.id)).toEqual([good.id]);
    // The suggested payment was for the old total.
    expect(await db.select().from(reconciliationMatches)).toHaveLength(0);

    // Restored, it is owed again but doesn't go back on the run by itself.
    expect(await restoreExpense(bad.id)).toMatchObject({ ok: true });
    expect((await saved(bad.id)).status).toBe("reimbursable");
    expect((await getReimbursementDetail(companyId, run.id))!.items).toHaveLength(1);
  });

  it("removes an unpaid reimbursement with nothing left on it", async () => {
    const bad = await claim();
    const run = await runOf([bad], null);
    expect(await disallow(bad.id)).toEqual({ ok: true });
    expect(await getReimbursementDetail(companyId, run.id)).toBeNull();
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.entityId, run.id));
    expect(entry!.action).toBe("reimbursement.delete");
  });
});

describe("figures", () => {
  it("leave the claim out, and it stays listed", async () => {
    const [bad, good] = [
      await claim({ vatPence: 1_000 }),
      await claim({ amountPence: 2_500, billable: true }),
    ];
    const [client] = await db.insert(clients).values({ companyId, name: "Acme" }).returning();
    await db.update(expenses).set({ clientId: client!.id, billable: true }).where(eq(expenses.companyId, companyId));
    expect(await disallow(bad.id)).toEqual({ ok: true });

    expect((await getProfitAndLoss(companyId, YEAR.from, YEAR.to)).expensePence).toBe(2_500);
    expect((await getExpenseByCategory(companyId, YEAR.from, YEAR.to))[0]!.totalPence).toBe(2_500);
    expect((await getVatSummary(companyId, YEAR.from, YEAR.to)).vatOnPurchasesPence).toBe(0);
    expect((await listRebillableExpenses(companyId)).map((e) => e.id)).toEqual([good.id]);

    const list = { sort: { sort: "date", dir: "desc" }, page: 1, pageSize: 25 } as const;
    const all = await listExpensePage(companyId, list);
    expect([all.total, all.amountPence]).toEqual([2, 2_500]);
    const only = await listExpensePage(companyId, { ...list, status: "disallowed" });
    expect([only.total, only.amountPence]).toEqual([1, 10_000]);
  });

  it("put the claim in its own section of the accountant pack, and match the reimbursement", async () => {
    const [bad, good] = [
      await claim({ spentAt: "2024-01-10" }),
      await claim({ amountPence: 2_500 }),
    ];
    await runOf([bad, good], "2025-08-31");
    expect(await disallow(bad.id)).toEqual({ ok: true });

    const data = await loadYearEndData(companyId, YEAR);
    const figures = deriveFigures(data);
    expect(figures.claimsNotAllowed.map((e) => e.id)).toEqual([bad.id]);
    expect(figures.periodExpenses.map((e) => e.id)).toEqual([good.id]);
    expect(figures.reimbursedEarlier).toEqual([]);
    const book = buildWorkbook(data, figures, { exportedOn: "2026-06-01" });
    expect(book.sheets.map((s) => s.name)).toContain("Claims not allowed");
    const problems = book.checks.flatMap((c) => c.items.map((i) => i.text)).join("\n");
    expect(problems).not.toContain("add up to");
    expect(book.checks.find((c) => c.key === "summary-ties")!.items).toEqual([]);
  });

  it("are the same for the assistant, which says why it isn't allowed", async () => {
    const [bad, good] = [await claim(), await claim({ amountPence: 2_500 })];
    const run = await runOf([bad, good], "2025-08-31");
    expect(await disallow(bad.id)).toEqual({ ok: true });
    const call = async (name: string, input: object) => {
      const tool = ASSISTANT_TOOLS.find((t) => t.name === name)!;
      return (await tool.execute(
        { companyId, recordScope: "all", sources: [] } as never,
        tool.inputSchema.parse(input) as never,
      )) as Record<string, unknown>;
    };
    expect(await call("search_expenses", {})).toMatchObject({ totalIncludingVat: "£25.00" });
    expect(await call("search_expenses", { status: "disallowed" })).toMatchObject({ totalIncludingVat: "£100.00" });
    expect(await call("get_expense", { reference: String(bad.refNumber) })).toMatchObject({
      notAllowed: { reason: REASON, markedBy: "Fran Founder" },
    });
    expect(await call("get_reimbursement", { reference: String(run.refNumber) })).toMatchObject({
      notAllowed: expect.stringContaining("£100.00"),
    });
  });
});

describe("refusals", () => {
  const refused = async (result: Promise<unknown>, message: string) =>
    expect(await result).toMatchObject({ ok: false, error: expect.stringContaining(message) });

  it("are for anyone but an admin", async () => {
    const bad = await claim();
    for (const role of ["user", "accountant"] as const) {
      await db.update(users).set({ role }).where(eq(users.id, fran));
      expect((await disallow(bad.id)).ok, role).toBe(false);
      expect((await restoreExpense(bad.id)).ok, role).toBe(false);
    }
    expect((await saved(bad.id)).status).toBe("reimbursable");
  });

  it("need a reason", async () => {
    const bad = await claim();
    expect(await disallowExpenses({ expenseIds: [bad.id], reason: "  " })).toMatchObject({
      ok: false,
      fieldErrors: { reason: expect.any(String) },
    });
  });

  it("cover costs nobody claimed, and change none of a selection when one is refused", async () => {
    const [bad, paid] = [await claim(), await claim({ status: "company_paid", paidByUserId: null })];
    await refused(disallow(bad.id, paid.id), "Only an expense someone paid for personally");
    expect((await saved(bad.id)).status).toBe("reimbursable");
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it("protect locked periods, by the expense date and the date it was paid back", async () => {
    const lock = (date: string | null) =>
      db.update(companies).set({ booksLockedThrough: date }).where(eq(companies.id, companyId));
    const old = await claim();
    await lock("2025-06-01");
    await refused(disallow(old.id), "locked");
    await lock(null);
    // Spent after the lock date but, oddly, paid back before it.
    const paidEarly = await claim({ spentAt: "2025-09-01" });
    await runOf([paidEarly], "2025-08-31");
    await lock("2025-08-31");
    await refused(disallow(paidEarly.id), "locked");
    await lock(null);
    expect(await disallow(old.id)).toEqual({ ok: true });
    await lock("2025-06-01");
    await refused(restoreExpense(old.id), "locked");
  });

  it("protect recharged expenses, including one recharged while an invoice is saved", async () => {
    const bad = await claim({ billable: true });
    const [client] = await db.insert(clients).values({ companyId, name: "Acme" }).returning();
    const [invoice] = await db
      .insert(invoices)
      .values({ companyId, number: "INV-1", clientId: client!.id, status: "draft", issueDate: "2025-07-01", dueDate: "2025-07-31", netPence: 1, vatPence: 0, grossPence: 1 })
      .returning();
    await db.insert(invoiceLineItems).values({
      invoiceId: invoice!.id, description: "Course", quantity: 1, unitPricePence: 1, position: 0, expenseId: bad.id,
    });
    await refused(disallow(bad.id), "INV-1");

    await db.update(invoices).set({ status: "void" }).where(eq(invoices.id, invoice!.id));
    expect(await disallow(bad.id)).toEqual({ ok: true });
    await expect(
      db.transaction((tx) => holdRebilledExpenses(tx as never, companyId, [bad.id])),
    ).rejects.toThrow(RebillChangedError);
  });

  it("are for a sole trader, who owes their own business nothing", async () => {
    const bad = await claim();
    await db.update(companies).set({ entityType: "sole_trader" }).where(eq(companies.id, companyId));
    await refused(disallow(bad.id), "limited company");
  });

  it("keep another company's claims out of reach", async () => {
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const theirs = await claim({ companyId: other!.id });
    await refused(disallow(theirs.id), "not found");
    expect((await saved(theirs.id)).status).toBe("reimbursable");
  });

  it("stop a claim that isn't allowed being changed, deleted or marked again", async () => {
    const bad = await claim();
    expect(await disallow(bad.id)).toEqual({ ok: true });
    const form = new FormData();
    for (const [k, v] of Object.entries({ description: "New", status: "recorded", amountPounds: "1", spentAt: "2025-06-01" })) form.set(k, v);
    await refused(updateExpense(bad.id, form), "marked as not allowed");
    await refused(deleteExpense(bad.id), "marked as not allowed");
    await refused(updateExpenseCoverDates(bad.id, { coversFrom: "", coversTo: "" }), "marked as not allowed");
    await refused(disallow(bad.id), "already marked");
    expect((await saved(bad.id)).disallowedReason).toBe(REASON);
  });
});

describe("bank suggestions", () => {
  async function suggestion(expenseId: string) {
    const [account] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Main", provider: "manual" } as typeof bankAccounts.$inferInsert)
      .returning();
    const [payment] = await db
      .insert(bankTransactions)
      .values({ bankAccountId: account!.id, externalId: "p1", bookedAt: "2025-06-02", amountPence: -10_000 } as typeof bankTransactions.$inferInsert)
      .returning();
    const [match] = await db
      .insert(reconciliationMatches)
      .values({ bankTransactionId: payment!.id, matchType: "expense", expenseId, confirmed: false })
      .returning();
    return match!;
  }

  it("go when the claim is marked", async () => {
    const bad = await claim();
    await suggestion(bad.id);
    expect(await disallow(bad.id)).toEqual({ ok: true });
    expect(await db.select().from(reconciliationMatches)).toHaveLength(0);
  });

  it("can't be confirmed if one appears just afterwards", async () => {
    const bad = await claim();
    expect(await disallow(bad.id)).toEqual({ ok: true });
    const match = await suggestion(bad.id);
    await expect(confirmMatch(companyId, match.id)).rejects.toThrow("marked as not allowed");
    expect((await saved(bad.id)).status).toBe("disallowed");
  });

  it("protect a claim already linked to a payment", async () => {
    const bad = await claim();
    const match = await suggestion(bad.id);
    await db.update(reconciliationMatches).set({ confirmed: true }).where(eq(reconciliationMatches.id, match.id));
    expect(await disallow(bad.id)).toMatchObject({ ok: false, error: expect.stringContaining("Unlink it first") });
  });
});

describe("calls that arrive together", () => {
  it("mark a claim once", async () => {
    const bad = await claim();
    const results = await Promise.all([disallow(bad.id), disallow(bad.id)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, bad.id), eq(auditLog.action, "expense.disallow")));
    expect(entries).toHaveLength(1);
  });
});

describe("limits on later claims", () => {
  it("gives the full rate miles back, and won't restore a claim once they're used", async () => {
    const miles = (mileageMiles: number, values = {}) =>
      claim({ category: "Mileage", mileageMiles, mileageRatePence: 45, amountPence: mileageMiles * 45, ...values });
    const bad = await miles(8_000);
    expect(await disallow(bad.id)).toEqual({ ok: true });
    expect(await listMileageClaimed(companyId, null)).toEqual([]);

    const small = await miles(2_000);
    expect(await restoreExpense(bad.id)).toMatchObject({ ok: true });
    expect(await disallow(bad.id)).toEqual({ ok: true });
    await db.update(expenses).set({ mileageMiles: 2_001 }).where(eq(expenses.id, small.id));
    expect(await restoreExpense(bad.id)).toMatchObject({ ok: false, error: expect.stringContaining("10,000 miles") });
    expect((await saved(bad.id)).status).toBe("disallowed");
  });

  it("frees the use of home month, and won't restore a claim once it's taken", async () => {
    const home = () => claim({ category: "Use of home", homeMonth: "2025-06-01", homeWorkerId: sam });
    const bad = await home();
    await expect(home()).rejects.toThrow();
    expect(await disallow(bad.id)).toEqual({ ok: true });
    await home();
    expect(await restoreExpense(bad.id)).toMatchObject({
      ok: false,
      error: expect.stringContaining("already been claimed"),
    });
    expect((await saved(bad.id)).status).toBe("disallowed");
  });
});

describe("a claim marked as not allowed just before another change is saved", () => {
  /** Runs `change` after the next update or delete of `table` is built, and before it is sent. */
  function justBefore(method: "update" | "delete", table: unknown, change: () => Promise<unknown>) {
    const real = db[method].bind(db) as (t: unknown) => object;
    let used = false;
    const hold = (query: object): object =>
      new Proxy(query, {
        get(target, key) {
          if (key === "then") {
            return (ok: never, fail: never) => change().then(() => target).then(ok, fail);
          }
          const value = Reflect.get(target, key);
          return typeof value === "function"
            ? (...args: unknown[]) => hold(value.apply(target, args))
            : value;
        },
      });
    return vi.spyOn(db, method).mockImplementation(((t: unknown) => {
      if (t !== table || used) return real(t);
      used = true;
      return hold(real(t));
    }) as never);
  }
  const removeFile = () => vi.spyOn(getStorage(), "delete").mockResolvedValue(undefined as never);
  const receiptOn = async (expenseId: string) =>
    (
      await db
        .insert(expenseReceipts)
        .values({ expenseId, blobPath: "receipts/a.pdf", filename: "a.pdf", contentType: "application/pdf", sizeBytes: 1 } as typeof expenseReceipts.$inferInsert)
        .returning()
    )[0]!;
  const CHANGED = { ok: false, error: expect.stringContaining("just been changed") };

  afterEach(() => vi.restoreAllMocks());

  it("keeps the dates it covers", async () => {
    const bad = await claim();
    justBefore("update", expenses, () => disallow(bad.id));
    expect(await updateExpenseCoverDates(bad.id, { coversFrom: "2025-06-01", coversTo: "2025-07-01" })).toMatchObject(CHANGED);
    expect(await saved(bad.id)).toMatchObject({ status: "disallowed", coversFrom: null });
  });

  it("isn't deleted, and keeps its receipt", async () => {
    const bad = await claim();
    await receiptOn(bad.id);
    const removed = removeFile();
    justBefore("delete", expenses, () => disallow(bad.id));
    expect(await deleteExpense(bad.id)).toMatchObject(CHANGED);
    expect((await saved(bad.id)).status).toBe("disallowed");
    expect(await db.select().from(expenseReceipts)).toHaveLength(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it("keeps a receipt that was being removed", async () => {
    const bad = await claim();
    const receipt = await receiptOn(bad.id);
    const removed = removeFile();
    justBefore("delete", expenseReceipts, () => disallow(bad.id));
    expect(await deleteReceipt(receipt.id)).toMatchObject(CHANGED);
    expect(await db.select().from(expenseReceipts)).toHaveLength(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it("still removes a receipt, and its file, from a claim that hasn't changed", async () => {
    const receipt = await receiptOn((await claim()).id);
    const removed = removeFile();
    expect(await deleteReceipt(receipt.id)).toMatchObject({ ok: true });
    expect(await db.select().from(expenseReceipts)).toHaveLength(0);
    expect(removed).toHaveBeenCalledWith("receipts/a.pdf");
  });

  it("keeps its amount when a suggested bank payment is accepted", async () => {
    const bad = await claim();
    const [account] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Current", provider: "statement" } as typeof bankAccounts.$inferInsert)
      .returning();
    const [payment] = await db
      .insert(bankTransactions)
      .values({ bankAccountId: account!.id, externalId: "p1", bookedAt: "2025-06-02", amountPence: -9_000 } as typeof bankTransactions.$inferInsert)
      .returning();
    const [match] = await db
      .insert(reconciliationMatches)
      .values({ bankTransactionId: payment!.id, matchType: "expense", expenseId: bad.id, confirmed: false })
      .returning();
    justBefore("update", expenses, () => disallow(bad.id));
    expect(await acceptReceiptMatchFor(companyId, match!.id, true)).toMatchObject(CHANGED);
    expect(await saved(bad.id)).toMatchObject({ status: "disallowed", amountPence: 10_000 });
  });
});
