import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, expenses, users } from "@/db/schema";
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

type Claimed = typeof import("@/lib/expenses/mileage-claimed");
/** Runs once, just before the next claim takes the lock: what someone else saved in the meantime. */
let beforeLock: ((tx: Parameters<Claimed["lockMileageClaims"]>[0]) => Promise<unknown>) | null = null;
vi.mock("@/lib/expenses/mileage-claimed", async (importOriginal) => {
  const actual = await importOriginal<Claimed>();
  return {
    ...actual,
    lockMileageClaims: async (...args: Parameters<Claimed["lockMileageClaims"]>) => {
      const run = beforeLock;
      beforeLock = null;
      await run?.(args[0]);
      return actual.lockMileageClaims(...args);
    },
  };
});

const { createExpense, updateExpense, commitExpenseImport } = await import("@/actions/expenses");
const { approvePendingExpense } = await import("@/lib/expenses/review");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

async function setup(entityType: EntityType, defaultMileageRatePence: number | null = null) {
  const company = await seedCompany(db, { name: "Miles Co", entityType, defaultMileageRatePence });
  companyId = company!.id;
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_1",
    email: "founder@example.com",
    name: "Fran",
    role: "admin",
  });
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

function mileageForm(fields: Record<string, string>) {
  const form = new FormData();
  form.set("description", "Drive to client");
  form.set("category", "Travel");
  form.set("status", "recorded");
  form.set("useMileage", "true");
  form.set("vatRate", "0");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
}

async function onlyExpense() {
  const [row] = await db
    .select({
      id: expenses.id,
      amountPence: expenses.amountPence,
      mileageRatePence: expenses.mileageRatePence,
      description: expenses.description,
    })
    .from(expenses)
    .where(eq(expenses.companyId, companyId));
  return row!;
}

describe("a sole trader's mileage", () => {
  beforeEach(() => setup("sole_trader"));

  it("is saved at HMRC's rate for the journey date, whatever rate was sent", async () => {
    const after = await createExpense(
      mileageForm({ spentAt: "2026-06-02", mileageMiles: "10", mileageRatePence: "45" }),
    );
    expect(after.ok).toBe(true);
    expect(await onlyExpense()).toMatchObject({
      amountPence: 550,
      mileageRatePence: 55,
      description: "Drive to client (10 miles @ 55p/mi)",
    });
  });

  it("is 45p for a journey before 6 April 2026", async () => {
    await createExpense(mileageForm({ spentAt: "2026-04-05", mileageMiles: "10" }));
    expect(await onlyExpense()).toMatchObject({ amountPence: 450, mileageRatePence: 45 });
  });

  it("keeps a saved claim's rate on an unrelated edit, and moves to HMRC's rate when asked", async () => {
    await createExpense(mileageForm({ spentAt: "2026-06-02", mileageMiles: "10" }));
    const saved = await onlyExpense();
    // A claim saved at 45p before this change, as some will have been.
    await db
      .update(expenses)
      .set({ mileageRatePence: 45, amountPence: 450 })
      .where(eq(expenses.id, saved.id));

    const edit = await updateExpense(
      saved.id,
      mileageForm({
        description: "Drive to client, return",
        spentAt: "2026-06-02",
        mileageMiles: "10",
        mileageRatePence: "45",
      }),
    );
    expect(edit.ok).toBe(true);
    expect(await onlyExpense()).toMatchObject({ amountPence: 450, mileageRatePence: 45 });

    const toHmrc = await updateExpense(
      saved.id,
      mileageForm({ spentAt: "2026-06-02", mileageMiles: "10", mileageRatePence: "55" }),
    );
    expect(toHmrc.ok).toBe(true);
    expect(await onlyExpense()).toMatchObject({ amountPence: 550, mileageRatePence: 55 });
  });

  it("works the rate out again when importing, rather than trusting the browser", async () => {
    const result = await commitExpenseImport(
      JSON.stringify([
        {
          rowNumber: 2,
          spentAt: "2026-06-02",
          description: "Site visit (10 miles @ 45p/mi)",
          category: "Travel",
          amountPence: 450,
          status: "recorded",
          paidByUserId: null,
          mileageMiles: 10,
          mileageRatePence: 45,
          errors: [],
        },
      ]),
    );
    expect(result.ok).toBe(true);
    expect(await onlyExpense()).toMatchObject({
      amountPence: 550,
      mileageRatePence: 55,
      description: "Site visit (10 miles @ 55p/mi)",
    });
  });
});

describe("a limited company's mileage", () => {
  it("keeps the rate the company entered", async () => {
    await setup("limited_company");
    await createExpense(mileageForm({ spentAt: "2026-06-02", mileageMiles: "10", mileageRatePence: "30" }));
    expect(await onlyExpense()).toMatchObject({ amountPence: 300, mileageRatePence: 30 });
  });

  it("fills in the company's own lower rate when none is sent", async () => {
    await setup("limited_company", 40);
    await createExpense(mileageForm({ spentAt: "2026-06-02", mileageMiles: "10", mileageRatePence: "" }));
    expect(await onlyExpense()).toMatchObject({ amountPence: 400, mileageRatePence: 40 });
  });
});

describe("the 10,000 mile limit", () => {
  const rows = () =>
    db
      .select({
        id: expenses.id,
        miles: expenses.mileageMiles,
        lowerRateMiles: expenses.lowerRateMiles,
        amountPence: expenses.amountPence,
        vehicleType: expenses.vehicleType,
      })
      .from(expenses)
      .where(eq(expenses.companyId, companyId))
      .orderBy(expenses.refNumber);
  const claim = (miles: number, fields: Record<string, string> = {}) =>
    createExpense(mileageForm({ spentAt: "2026-06-02", mileageMiles: String(miles), ...fields }));

  it("splits the claim that crosses it, and never uses the miles up twice after an edit or delete", async () => {
    await setup("sole_trader");
    await claim(6_000);
    await claim(6_000);
    const [first, second] = await rows();
    expect(second).toMatchObject({ lowerRateMiles: 2_000, amountPence: 4_000 * 55 + 2_000 * 25 });

    // 100 more miles on the first claim are all past the limit; the second claim stays as it is.
    const edit = await updateExpense(
      first!.id,
      mileageForm({ spentAt: "2026-06-02", mileageMiles: "6100", mileageRatePence: "55" }),
    );
    expect(edit.ok).toBe(true);
    expect((await rows()).map((r) => r.lowerRateMiles)).toEqual([100, 2_000]);

    await db.delete(expenses).where(eq(expenses.id, first!.id));
    await claim(6_500);
    expect((await rows()).map((r) => r.lowerRateMiles)).toEqual([2_000, 500]);
  });

  it("starts again each tax year, and doesn't count motorcycles", async () => {
    await setup("sole_trader");
    await claim(10_000, { spentAt: "2027-04-05" });
    await claim(100, { spentAt: "2027-04-06" });
    await claim(100, { spentAt: "2027-04-05", vehicleType: "motorcycle" });
    expect((await rows()).map((r) => [r.lowerRateMiles, r.amountPence, r.vehicleType])).toEqual([
      [null, 550_000, "car_or_van"],
      [null, 5_500, "car_or_van"],
      [null, 2_400, "motorcycle"],
    ]);
  });

  it("counts a sole trader's claims with no payer as the owner's, and another company's not at all", async () => {
    await setup("sole_trader");
    const [me] = await db.select({ id: users.id }).from(users).where(eq(users.companyId, companyId));
    const other = await seedCompany(db, { name: "Other", slug: "other-miles", entityType: "sole_trader" });
    const mileage = { description: "Drive", category: "Mileage", amountPence: 1, spentAt: "2026-06-01", taxCode: "outside_scope" as const };
    await db.insert(expenses).values([
      { ...mileage, companyId, mileageMiles: 9_000, mileageRatePence: 55 },
      { ...mileage, companyId, mileageMiles: 900, mileageRatePence: 55, paidByUserId: me!.id },
      { ...mileage, companyId: other!.id, mileageMiles: 9_000, mileageRatePence: 55 },
    ]);
    await claim(150);
    expect((await rows()).at(-1)).toMatchObject({ miles: 150, lowerRateMiles: 50 });
  });

  it("gives the last full rate miles to one of two claims that arrive together", async () => {
    await setup("sole_trader");
    await claim(9_900);
    const results = await Promise.all([claim(100), claim(100)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect((await rows()).slice(1).map((r) => r.lowerRateMiles).sort()).toEqual([100, null]);
  });

  it("refuses an edit when another claim takes the last full rate miles before it saves", async () => {
    await setup("sole_trader");
    await claim(9_800);
    await claim(100);
    const second = (await rows())[1]!;
    const edit = () =>
      updateExpense(
        second.id,
        mileageForm({ spentAt: "2026-06-02", mileageMiles: "200", mileageRatePence: "55" }),
      );

    // 200 miles fit when the edit is priced, but 100 of them are gone by the time it saves.
    beforeLock = (tx) =>
      tx.insert(expenses).values({
        companyId,
        description: "Someone else's trip",
        category: "Mileage",
        spentAt: "2026-06-02",
        amountPence: 5_500,
        taxCode: "outside_scope",
        mileageMiles: 100,
        mileageRatePence: 55,
      });
    expect(await edit()).toEqual({ ok: false, error: expect.stringContaining("Save this one again") });
    expect((await rows())[1]).toEqual(second);

    // Saving again prices it with what is left, so the full rate miles stop at 10,000.
    expect((await edit()).ok).toBe(true);
    const after = await rows();
    expect(after[1]).toMatchObject({ miles: 200, lowerRateMiles: 100, amountPence: 100 * 55 + 100 * 25 });
    expect(after.reduce((n, r) => n + r.miles! - (r.lowerRateMiles ?? 0), 0)).toBe(10_000);
  });

  describe("pending claims", () => {
    /** An expense waiting for review, edited into a mileage claim. */
    async function pendingClaim(miles: number) {
      const [me] = await db.select({ id: users.id }).from(users).where(eq(users.companyId, companyId));
      const [row] = await db
        .insert(expenses)
        .values({
          companyId,
          description: "Trip",
          amountPence: 1_000,
          status: "pending",
          taxCode: "outside_scope",
          submittedByUserId: me!.id,
          createdByUserId: me!.id,
        })
        .returning({ id: expenses.id });
      const edit = await updateExpense(
        row!.id,
        mileageForm({ spentAt: "2026-06-02", mileageMiles: String(miles), mileageRatePence: "55" }),
      );
      expect(edit.ok).toBe(true);
      return { id: row!.id, ctx: { companyId, localUserId: me!.id } };
    }

    it("are priced again when approved, so two don't both get the full rate", async () => {
      await setup("limited_company");
      const a = await pendingClaim(6_000);
      const b = await pendingClaim(6_000);
      expect((await rows()).map((r) => r.lowerRateMiles)).toEqual([null, null]);

      const approve = (c: typeof a) => approvePendingExpense(c.ctx, c.id, { status: "reimbursable" });
      const results = await Promise.all([approve(a), approve(b)]);
      expect(results.every((r) => r.ok)).toBe(true);
      const after = await rows();
      expect(after.map((r) => r.lowerRateMiles).sort()).toEqual([2_000, null]);
      expect(after.reduce((n, r) => n + r.amountPence, 0)).toBe(10_000 * 55 + 2_000 * 25);
    });

    it("can be approved as an ordinary expense, which drops the miles at both rates", async () => {
      await setup("limited_company");
      await claim(9_950, { status: "reimbursable" });
      const c = await pendingClaim(100);
      expect((await rows())[1]).toMatchObject({ lowerRateMiles: 50 });
      const result = await approvePendingExpense(c.ctx, c.id, {
        status: "recorded",
        fields: {
          description: "Train",
          category: "Travel",
          spentAt: "2026-06-02",
          amountPence: 1_000,
          foreignCurrency: null,
          originalAmountMinor: null,
          vatRate: 0,
          billable: false,
          clientId: null,
          orderId: null,
        },
      });
      expect(result.ok).toBe(true);
      expect((await rows())[1]).toMatchObject({ miles: null, lowerRateMiles: null, vehicleType: null });
    });
  });

  it("carries from row to row in an import", async () => {
    await setup("sole_trader");
    const row = (rowNumber: number, miles: number) => ({
      rowNumber,
      spentAt: "2026-06-02",
      description: "Trip",
      category: "Mileage",
      amountPence: 1,
      status: "recorded",
      paidByUserId: null,
      mileageMiles: miles,
      mileageRatePence: 55,
      errors: [],
    });
    expect((await commitExpenseImport(JSON.stringify([row(2, 9_950), row(3, 100)]))).ok).toBe(true);
    expect((await rows()).map((r) => r.lowerRateMiles)).toEqual([null, 50]);
  });

  it("refuses a bicycle for a sole trader and pays a company's at 20p", async () => {
    await setup("sole_trader");
    expect(await claim(10, { vehicleType: "bicycle" })).toMatchObject({
      ok: false,
      fieldErrors: { vehicleType: expect.stringContaining("bicycles") },
    });
    await db.update(companies).set({ entityType: "limited_company" }).where(eq(companies.id, companyId));
    await claim(10, { vehicleType: "bicycle" });
    expect(await rows()).toMatchObject([{ vehicleType: "bicycle", amountPence: 200 }]);
  });
});
