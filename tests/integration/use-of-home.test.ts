import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankTransactions, companies, expenses, users } from "@/db/schema";
import type { EntityType } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_1", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "founder@example.com" },
    firstName: "Fran",
    lastName: "Founder",
    publicMetadata: {},
  })),
}));

const { approveExpense, createExpense, updateExpense } = await import("@/actions/expenses");
const { linkExpenseToBankTx } = await import("@/lib/bank/expense-link");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let fran: string;
let sam: string;

async function setup(entityType: EntityType) {
  companyId = (await seedCompany(db, { name: "Home Co", entityType, vatRegistered: true }))!.id;
  const people = await db
    .insert(users)
    .values([
      { companyId, clerkUserId: "user_clerk_1", email: "founder@example.com", name: "Fran", role: "admin" },
      { companyId, clerkUserId: "user_clerk_2", email: "sam@example.com", name: "Sam", role: "user" },
    ])
    .returning({ id: users.id });
  [fran, sam] = people.map((p) => p.id) as [string, string];
  await db.update(companies).set({ ownerUserId: fran }).where(eq(companies.id, companyId));
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function homeForm(fields: Record<string, string>) {
  const form = new FormData();
  const all = {
    description: "Working from home",
    category: "Use of home",
    status: "recorded",
    homeMonth: "2026-06",
    vatRate: "20",
    taxCode: "standard",
    amountPounds: "999",
    ...fields,
  };
  for (const [k, v] of Object.entries(all)) form.set(k, v);
  return form;
}

const rows = () =>
  db
    .select({
      id: expenses.id,
      amountPence: expenses.amountPence,
      vatPence: expenses.vatPence,
      taxCode: expenses.taxCode,
      spentAt: expenses.spentAt,
      homeMonth: expenses.homeMonth,
      homeHours: expenses.homeHours,
      homeWeeks: expenses.homeWeeks,
      homeWorkerId: expenses.homeWorkerId,
    })
    .from(expenses)
    .where(eq(expenses.companyId, companyId))
    .orderBy(expenses.refNumber);

/** A payment out of the company's bank account on 30 June 2026. */
async function paymentOut(pence: number) {
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Main", provider: "manual" } as typeof bankAccounts.$inferInsert)
    .returning();
  const [payment] = await db
    .insert(bankTransactions)
    .values({
      bankAccountId: account!.id,
      externalId: "p1",
      bookedAt: "2026-06-30",
      amountPence: -pence,
    } as typeof bankTransactions.$inferInsert)
    .returning();
  return payment!;
}

const ALREADY = { ok: false, fieldErrors: { homeMonth: expect.stringContaining("already been claimed") } };

describe("a sole trader's use of home", () => {
  beforeEach(() => setup("sole_trader"));
  const hours = (homeHours: string, fields: Record<string, string> = {}) =>
    homeForm({ homeBasis: "hours", homeHours, ...fields });

  it("is worked out from the hours, whatever amount and VAT were sent", async () => {
    expect((await createExpense(hours("60"))).ok).toBe(true);
    expect((await rows())[0]).toMatchObject({
      amountPence: 1_800,
      vatPence: 0,
      taxCode: "outside_scope",
      spentAt: "2026-06-30",
      homeMonth: "2026-06-01",
      homeHours: 60,
      homeWeeks: null,
      homeWorkerId: fran,
    });
  });

  it("can be claimed once a month for the business, whoever is named, even when claims arrive together", async () => {
    const results = await Promise.all([
      createExpense(hours("60")),
      createExpense(hours("120", { paidByUserId: sam })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject(ALREADY);
    expect(await rows()).toHaveLength(1);
    expect((await createExpense(hours("60", { homeMonth: "2026-05" }))).ok).toBe(true);
  });

  it("is still one a month after the business changes owner, or the owner's account is deleted", async () => {
    await createExpense(hours("60"));
    await db.update(companies).set({ ownerUserId: sam }).where(eq(companies.id, companyId));
    expect(await createExpense(hours("60"))).toMatchObject(ALREADY);
    await db.update(expenses).set({ homeWorkerId: null }).where(eq(expenses.companyId, companyId));
    expect(await createExpense(hours("60"))).toMatchObject(ALREADY);
    expect(await rows()).toHaveLength(1);
  });

  it("can be changed, but not onto a month already claimed", async () => {
    await createExpense(hours("60"));
    await createExpense(hours("30", { homeMonth: "2026-05" }));
    const second = (await rows())[1]!;
    expect((await updateExpense(second.id, hours("101", { homeMonth: "2026-05" }))).ok).toBe(true);
    expect((await rows())[1]).toMatchObject({ amountPence: 2_600, homeHours: 101 });
    expect(await updateExpense(second.id, hours("101"))).toMatchObject(ALREADY);
    expect((await rows())[1]).toMatchObject({ homeMonth: "2026-05-01" });
  });

  it("keeps a typed amount for actual costs, which free the month again", async () => {
    await createExpense(hours("60"));
    const first = (await rows())[0]!;
    const actual = homeForm({ homeBasis: "", amountPounds: "42.50", taxCode: "exempt", vatRate: "0" });
    expect((await updateExpense(first.id, actual)).ok).toBe(true);
    expect((await rows())[0]).toMatchObject({
      amountPence: 4_250,
      homeMonth: null,
      homeHours: null,
      homeWorkerId: null,
    });
    expect((await createExpense(hours("60"))).ok).toBe(true);
    // Any number of actual cost expenses is fine.
    expect((await createExpense(actual)).ok).toBe(true);
  });

  it("must go by hours, and can't be linked to a payment", async () => {
    expect(await createExpense(homeForm({ homeBasis: "month" }))).toMatchObject({
      ok: false,
      fieldErrors: { homeHours: expect.any(String) },
    });
    expect(await createExpense(hours("60", { bankTransactionId: fran }))).toMatchObject({
      error: expect.stringContaining("bank transaction"),
    });
    await createExpense(hours("60"));
    const payment = await paymentOut(1_800);
    await expect(
      linkExpenseToBankTx(companyId, { expenseId: (await rows())[0]!.id, bankTransactionId: payment.id }),
    ).rejects.toThrow("isn't paid from the bank");
  });

  it("isn't available on an expense still to be approved", async () => {
    const [row] = await db
      .insert(expenses)
      .values({ companyId, description: "Claim", amountPence: 100, status: "pending", taxCode: "outside_scope" })
      .returning({ id: expenses.id });
    for (const save of [updateExpense, approveExpense]) {
      expect(await save(row!.id, hours("60"))).toMatchObject({
        ok: false,
        error: expect.stringContaining("Approve this expense before"),
      });
    }
  });
});

describe("a limited company's homeworking allowance", () => {
  beforeEach(() => setup("limited_company"));

  it("is by the week or month, once for each person", async () => {
    const month = (fields: Record<string, string>) => createExpense(homeForm({ homeBasis: "month", ...fields }));
    expect((await month({ status: "reimbursable", paidByUserId: fran })).ok).toBe(true);
    expect(await month({ status: "company_paid", homeWorkerId: fran })).toMatchObject(ALREADY);
    const weeks = await createExpense(
      homeForm({ homeBasis: "weeks", homeWeeks: "3", status: "company_paid", homeWorkerId: sam }),
    );
    expect(weeks.ok).toBe(true);
    expect(await rows()).toMatchObject([
      { amountPence: 2_600, homeWorkerId: fran, homeWeeks: null, homeHours: null },
      { amountPence: 1_800, homeWorkerId: sam, homeWeeks: 3 },
    ]);
  });

  it("can be linked to the payment that settled it", async () => {
    await createExpense(homeForm({ homeBasis: "month", status: "company_paid", homeWorkerId: fran }));
    const payment = await paymentOut(2_600);
    const expenseId = (await rows())[0]!.id;
    const linked = await linkExpenseToBankTx(companyId, { expenseId, bankTransactionId: payment.id });
    expect(linked.matchId).toBeTruthy();
    expect((await rows())[0]).toMatchObject({ amountPence: 2_600, homeMonth: "2026-06-01" });
  });

  it("needs to say who worked from home, from this company", async () => {
    const other = await seedCompany(db, { name: "Other" });
    const [stranger] = await db
      .insert(users)
      .values({ companyId: other!.id, clerkUserId: "x", email: "x@example.com", role: "admin" })
      .returning({ id: users.id });
    for (const homeWorkerId of ["", stranger!.id]) {
      expect(
        await createExpense(homeForm({ homeBasis: "month", status: "company_paid", homeWorkerId })),
      ).toMatchObject({ ok: false, fieldErrors: { homeWorkerId: "Choose who worked from home" } });
    }
    expect(await rows()).toHaveLength(0);
  });

  it("doesn't go by hours, except on a claim saved before the business changed type", async () => {
    const byHours = homeForm({ homeBasis: "hours", homeHours: "60", status: "company_paid", homeWorkerId: fran });
    expect(await createExpense(byHours)).toMatchObject({ ok: false, fieldErrors: { homeHours: expect.any(String) } });
    await db.update(companies).set({ entityType: "sole_trader" }).where(eq(companies.id, companyId));
    await createExpense(byHours);
    await db.update(companies).set({ entityType: "limited_company" }).where(eq(companies.id, companyId));
    byHours.set("description", "Home office");
    expect((await updateExpense((await rows())[0]!.id, byHours)).ok).toBe(true);
  });
});
