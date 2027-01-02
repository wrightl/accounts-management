import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  companies,
  expenseReceipts,
  expenses,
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

const { deleteExpense, disallowExpenses, restoreExpense, updateExpense } = await import("@/actions/expenses");
const { saveOpeningBalances, settleOldClaims, unsettleOldClaim } = await import("@/actions/ledger");
const { createReimbursementRun } = await import("@/actions/reimbursements");
const { getStorage } = await import("@/lib/storage");
const { listClaimsBeforeOpening } = await import("@/lib/expenses/settle");
const { writeOpeningBalances } = await import("@/lib/ledger/opening-balances");
const { getDirectorLoanAccounts } = await import("@/lib/ledger/queries");
const { getProfitAndLoss } = await import("@/lib/reports/queries");
const { getReimbursementBalances } = await import("@/lib/reimbursements/queries");
const { loadYearEndData } = await import("@/lib/year-end/data");
const { deriveFigures } = await import("@/lib/year-end/figures");
const { ASSISTANT_TOOLS } = await import("@/lib/assistant/tools/catalog");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let fran: string;
let sam: string;

const AS_AT = "2026-03-31";
const YEAR = { from: "2025-04-01", to: AS_AT };
const NEXT_YEAR = { from: "2026-04-01", to: "2027-03-31" };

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
const loan = async (userId = sam) =>
  (await getDirectorLoanAccounts(companyId, "2026-06-01")).directors.find((d) => d.userId === userId)!.balancePence;

const LOCKED = AS_AT;

/** Opening balances, with the company owing Sam £100. */
async function opening(asAt: string | null, samPence = 10_000) {
  return db.transaction((tx) =>
    writeOpeningBalances(tx as never, {
      companyId,
      userId: fran,
      asAt,
      reservesPence: 0,
      directorBalances: samPence ? [{ userId: sam, pence: samPence }] : [],
    }),
  );
}
const refused = async (result: Promise<unknown>, message: string) =>
  expect(await result).toMatchObject({ ok: false, error: expect.stringContaining(message) });

describe("settling a claim from before the opening balances", () => {
  it("stops it being owed twice, and keeps it as a cost", async () => {
    const old = await claim();
    await opening(AS_AT);
    expect(await loan()).toBe(10_000);
    expect((await getReimbursementBalances(companyId))[0]!.totalPence).toBe(10_000);

    expect(await settleOldClaims([old.id])).toEqual({ ok: true });

    expect((await saved(old.id)).status).toBe("in_opening_balance");
    expect(await loan()).toBe(10_000);
    expect(await getReimbursementBalances(companyId)).toEqual([]);
    expect(await listClaimsBeforeOpening(companyId, AS_AT)).toEqual([]);
    expect((await getProfitAndLoss(companyId, YEAR.from, YEAR.to)).expensePence).toBe(10_000);
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.entityId, old.id));
    expect(entry).toMatchObject({ action: "expense.settle", actorUserId: fran });
  });

  it("works in a locked period, and an accountant can do it", async () => {
    const old = await claim();
    await opening(AS_AT);
    await db.update(companies).set({ booksLockedThrough: LOCKED }).where(eq(companies.id, companyId));
    await db.update(users).set({ role: "accountant" }).where(eq(users.id, fran));
    expect(await settleOldClaims([old.id])).toEqual({ ok: true });
    expect(await unsettleOldClaim(old.id)).toMatchObject({ ok: true });
    expect((await saved(old.id)).status).toBe("reimbursable");
  });

  it("lists who it can and can't be sure about", async () => {
    const mine = await claim({ paidByUserId: fran, description: "Fran's" });
    const old = await claim();
    const onRun = await claim({ spentAt: AS_AT, description: "On a run" });
    const run = await runOf([onRun], null);
    await claim({ spentAt: "2026-04-01", description: "Since then" });
    await claim({ status: "company_paid", paidByUserId: null });
    await opening(AS_AT);
    const listed = await listClaimsBeforeOpening(companyId, AS_AT);
    expect(listed.map((c) => [c.id, c.hasOpeningBalance, c.reimbursementId])).toEqual([
      [mine.id, false, null],
      [old.id, true, null],
      [onRun.id, true, run.id],
    ]);
    expect(await listClaimsBeforeOpening(companyId, null)).toEqual([]);
  });

  it("can be chosen for someone whose opening balance was nil, which isn't stored", async () => {
    // Fran's claims and what Fran owed came to nothing, so this claim is already counted.
    const mine = await claim({ paidByUserId: fran });
    await db.transaction((tx) =>
      writeOpeningBalances(tx as never, {
        companyId,
        userId: fran,
        asAt: AS_AT,
        reservesPence: 0,
        directorBalances: [{ userId: fran, pence: 0 }],
      }),
    );
    expect(await listClaimsBeforeOpening(companyId, AS_AT)).toMatchObject([
      { id: mine.id, hasOpeningBalance: false },
    ]);
    expect(await settleOldClaims([mine.id])).toEqual({ ok: true });
    expect((await saved(mine.id)).status).toBe("in_opening_balance");
    expect(await loan(fran)).toBe(0);
    expect(await getReimbursementBalances(companyId)).toEqual([]);
  });

  it("is refused for anything it doesn't cover, and changes none of a selection", async () => {
    const old = await claim();
    await refused(settleOldClaims([old.id]), "Set the opening balances first");
    await opening(AS_AT);
    const later = await claim({ spentAt: "2026-04-01" });
    const company = await claim({ status: "company_paid", paidByUserId: null });
    const onRun = await claim();
    await runOf([onRun], null);
    await refused(settleOldClaims([old.id, later.id]), "Something changed");
    await refused(settleOldClaims([old.id, company.id]), "Something changed");
    await refused(settleOldClaims([old.id, onRun.id]), "is on a reimbursement");
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const theirs = await claim({ companyId: other!.id });
    await refused(settleOldClaims([theirs.id]), "Something changed");
    expect((await saved(old.id)).status).toBe("reimbursable");
    expect((await saved(theirs.id)).status).toBe("reimbursable");
    expect(await db.select().from(auditLog)).toHaveLength(0);

    await db.update(users).set({ role: "user" }).where(eq(users.id, fran));
    expect((await settleOldClaims([old.id])).ok).toBe(false);
    await db.update(users).set({ role: "admin" }).where(eq(users.id, fran));
    await db.update(companies).set({ entityType: "sole_trader" }).where(eq(companies.id, companyId));
    await refused(settleOldClaims([old.id]), "limited company");
  });

  it("settles a claim once when two calls arrive together", async () => {
    const old = await claim();
    await opening(AS_AT);
    const results = await Promise.all([settleOldClaims([old.id]), settleOldClaims([old.id])]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(auditLog)).toHaveLength(1);
  });
});

describe("a settled claim", () => {
  it("can't be reimbursed, changed, deleted or marked as not allowed until it's put back", async () => {
    const old = await claim();
    await opening(AS_AT);
    await settleOldClaims([old.id]);
    const form = new FormData();
    for (const [k, v] of Object.entries({ description: "New", status: "recorded", amountPounds: "1", spentAt: "2025-06-01" })) form.set(k, v);
    await refused(updateExpense(old.id, form), "included in your opening balances");
    await refused(deleteExpense(old.id), "included in your opening balances");
    await refused(disallowExpenses({ expenseIds: [old.id], reason: "No" }), "Put it back");
    const run = new FormData();
    for (const [k, v] of Object.entries({ payeeUserId: sam, expenseIdsJson: JSON.stringify([old.id]), reference: "R1", reimbursementDate: "" })) run.set(k, v);
    await refused(createReimbursementRun(run), "not reimbursable");
    expect((await saved(old.id)).status).toBe("in_opening_balance");

    expect(await unsettleOldClaim(old.id)).toMatchObject({ ok: true });
    await refused(unsettleOldClaim(old.id), "isn't marked as included");
    expect(await createReimbursementRun(run)).toMatchObject({ ok: true });
  });

  it("isn't touched by undoing a different kind of claim, or by another company", async () => {
    const old = await claim();
    await opening(AS_AT);
    await settleOldClaims([old.id]);
    await refused(restoreExpense(old.id), "isn't marked as not allowed");
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const theirs = await claim({ companyId: other!.id, status: "in_opening_balance" });
    await refused(unsettleOldClaim(theirs.id), "isn't marked as included");
    await opening(null);
    expect((await saved(theirs.id)).status).toBe("in_opening_balance");
  });

  it("is owed again when the opening balances move before it, or are cleared", async () => {
    const [early, late] = [await claim({ spentAt: "2025-03-01" }), await claim()];
    await opening(AS_AT);
    await settleOldClaims([early.id, late.id]);
    // The same balances saved again leave it alone.
    expect(await opening(AS_AT, 20_000)).toEqual([]);
    expect(await opening("2025-03-31")).toEqual(["EXP-0002"]);
    expect([(await saved(early.id)).status, (await saved(late.id)).status]).toEqual(["in_opening_balance", "reimbursable"]);

    // Clearing the date on the form, which says so in the audit log.
    expect(await saveOpeningBalances(new FormData())).toMatchObject({ ok: true });
    expect((await saved(early.id)).status).toBe("reimbursable");
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, "ledger.opening_balances"));
    expect(entry!.meta).toMatchObject({ claimsOwedAgain: ["EXP-0001"] });
  });

  it("is owed at the opening date in the accountant pack, and not a year later", async () => {
    const old = await claim();
    await opening(AS_AT);
    await settleOldClaims([old.id]);
    const owed = async (period: { from: string; to: string }) =>
      deriveFigures(await loadYearEndData(companyId, period)).awaitingReimbursement.map((e) => e.id);
    expect(await owed(YEAR)).toEqual([old.id]);
    expect(await owed(NEXT_YEAR)).toEqual([]);
  });

  it("still counts in the assistant's expense total, and can be filtered", async () => {
    const old = await claim();
    await claim({ amountPence: 2_500, spentAt: "2026-04-01" });
    await opening(AS_AT);
    await settleOldClaims([old.id]);
    const tool = ASSISTANT_TOOLS.find((t) => t.name === "search_expenses")!;
    const call = async (input: object) =>
      tool.execute({ companyId, recordScope: "all", sources: [] } as never, tool.inputSchema.parse(input) as never);
    expect(await call({})).toMatchObject({ totalIncludingVat: "£125.00" });
    expect(await call({ status: "in_opening_balance" })).toMatchObject({ totalIncludingVat: "£100.00" });
  });
});

describe("deleting an expense that changes at the same moment", () => {
  it("keeps the expense and its receipt", async () => {
    const old = await claim();
    await opening(AS_AT);
    await db.insert(expenseReceipts).values({ expenseId: old.id, blobPath: "receipts/a.pdf", filename: "a.pdf", contentType: "application/pdf", sizeBytes: 1 } as typeof expenseReceipts.$inferInsert);
    const remove = vi.spyOn(getStorage(), "delete").mockResolvedValue(undefined as never);
    // Settled just before the delete reaches the database.
    const realDelete = db.delete.bind(db);
    const spy = vi.spyOn(db, "delete").mockImplementation(((table: never) => {
      if ((table as unknown) !== expenses) return realDelete(table);
      return {
        where: (condition: never) => ({
          returning: async (columns: never) => {
            await db.update(expenses).set({ status: "in_opening_balance" }).where(eq(expenses.id, old.id));
            return realDelete(expenses).where(condition).returning(columns);
          },
        }),
      };
    }) as never);
    await refused(deleteExpense(old.id), "just been changed");
    spy.mockRestore();
    expect((await saved(old.id)).status).toBe("in_opening_balance");
    expect(remove).not.toHaveBeenCalled();
    remove.mockRestore();
  });
});
