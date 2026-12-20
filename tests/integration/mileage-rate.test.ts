import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { expenses, users } from "@/db/schema";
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

const { createExpense, updateExpense, commitExpenseImport } = await import("@/actions/expenses");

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
