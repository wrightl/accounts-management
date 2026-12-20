import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  bankTransactions,
  categoryRules,
  companies,
  companyMemberships,
  users,
} from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import type { ParsedBankRow } from "@/lib/bank/types";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/ai/models", () => ({
  ASSISTANT_MODEL: "test/assistant",
  BULK_MODEL: "test/bulk",
  aiGatewayConfigured: () => false,
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_rules", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "rules@example.com" },
    firstName: "Rules",
    lastName: "Person",
    publicMetadata: {},
  })),
}));

// The real rules, wrapped so a test can make applying them fail once.
vi.mock("@/lib/bank/category-rules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bank/category-rules")>();
  return { ...actual, applyCategoryRules: vi.fn(actual.applyCategoryRules) };
});

const rules = await import("@/lib/bank/category-rules");
const { ingestBankRows } = await import("@/lib/bank/ingest");
const actions = await import("@/actions/category-rules");
const { updateBankCategory } = await import("@/actions/bank");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let accountId: string;
let userId: string;

async function pay(
  counterparty: string,
  bookedAt: string,
  amountPence = -1_999,
  spendingCategory: string | null = null,
  account = accountId,
) {
  const [row] = await db
    .insert(bankTransactions)
    .values({
      bankAccountId: account,
      externalId: `${counterparty}-${bookedAt}-${Math.random()}`,
      bookedAt,
      amountPence,
      counterparty,
      spendingCategory,
    })
    .returning();
  return row!.id;
}

async function categoryOf(id: string) {
  const [row] = await db
    .select({ c: bankTransactions.spendingCategory })
    .from(bankTransactions)
    .where(eq(bankTransactions.id, id));
  return row!.c;
}

function parsed(counterparty: string, bookedAt: string, amountPence = -1_999): ParsedBankRow {
  return {
    externalId: `new-${counterparty}-${bookedAt}`,
    bookedAt,
    amountPence,
    counterparty,
    reference: null,
    description: null,
    spendingCategory: null,
    tags: [],
    raw: {},
  };
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Rules Co", booksLockedThrough: "2026-03-31" })).id;
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Current", provider: "starling" })
    .returning();
  accountId = account!.id;
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_rules", email: "rules@example.com", name: "Rules", role: "admin" })
    .returning();
  userId = user!.id;
  await db.insert(companyMemberships).values({ userId, companyId, role: "admin" });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("offering a rule after a category change", () => {
  it("counts the payee's other payments, and those it would leave alone in a locked period", async () => {
    const first = await pay("ADOBE *CREATIVE 4412", "2026-11-02", -1_999, "software");
    await pay("Adobe Creative Cloud", "2026-10-02");
    await pay("ADOBE CREATIVE", "2026-09-02", -1_999, "office");
    await pay("Adobe Creative", "2026-08-02", -1_999, "software"); // already right
    await pay("ADOBE CREATIVE", "2026-02-02"); // locked
    await pay("Adobe Creative", "2026-11-05", 5_000); // money in: never changed
    await pay("Adobe Stock", "2026-11-06"); // another payee

    const offer = await rules.getCategoryRuleOffer(companyId, first);
    expect(offer).toMatchObject({
      payeeLabel: "ADOBE *CREATIVE 4412",
      category: "software",
      otherCount: 2,
      lockedCount: 1,
      replaces: null,
    });
  });

  it("asks nothing for money in, a payment with no payee or category, or another company's payment", async () => {
    const credit = await pay("Acme", "2026-11-02", 10_000, "sales");
    const noPayee = await pay("", "2026-11-02", -500, "travel");
    const noCategory = await pay("Trainline", "2026-11-02");
    expect(await rules.getCategoryRuleOffer(companyId, credit)).toBeNull();
    expect(await rules.getCategoryRuleOffer(companyId, noPayee)).toBeNull();
    expect(await rules.getCategoryRuleOffer(companyId, noCategory)).toBeNull();

    const other = (await seedCompany(db, { name: "Other Co" })).id;
    const tx = await pay("Trainline", "2026-11-02", -500, "travel");
    expect(await rules.getCategoryRuleOffer(other, tx)).toBeNull();
    await expect(rules.saveCategoryRuleFromTransaction(other, userId, tx)).rejects.toBeInstanceOf(
      rules.CategoryRuleError,
    );
  });

  it("stops asking once the rule exists or the person says not for this payee", async () => {
    const a = await pay("Trainline", "2026-11-02", -500, "travel");
    await rules.saveCategoryRuleFromTransaction(companyId, userId, a);
    expect(await rules.getCategoryRuleOffer(companyId, a)).toBeNull();

    // A different category for the same payee offers to replace the rule.
    await db.update(bankTransactions).set({ spendingCategory: "meals" }).where(eq(bankTransactions.id, a));
    expect(await rules.getCategoryRuleOffer(companyId, a)).toMatchObject({ replaces: "travel" });

    const b = await pay("Uber", "2026-11-02", -900, "travel");
    await rules.declineCategoryRuleForTransaction(companyId, userId, b);
    expect(await rules.getCategoryRuleOffer(companyId, b)).toBeNull();
  });
});

describe("saying Yes", () => {
  it("changes the payee's other payments but never one in a locked period", async () => {
    const first = await pay("ADOBE *CREATIVE 4412", "2026-11-02", -1_999, "software");
    const open = await pay("Adobe Creative Cloud", "2026-10-02", -1_999, "office");
    const locked = await pay("ADOBE CREATIVE", "2026-02-02", -1_999, "office");
    const credit = await pay("Adobe Creative", "2026-11-05", 5_000);

    const saved = await rules.saveCategoryRuleFromTransaction(companyId, userId, first);
    expect(saved.changedIds).toEqual([open]);
    expect(saved.skippedLocked).toBe(1);
    expect(await categoryOf(open)).toBe("Software");
    expect(await categoryOf(locked)).toBe("office");
    expect(await categoryOf(credit)).toBeNull();
  });
});

describe("new payments from the bank", () => {
  it("are categorised by the company's rules before anything is suggested", async () => {
    await db.insert(categoryRules).values([
      { companyId, payeeKey: "adobe creative", payeeLabel: "Adobe", category: "software" },
      { companyId, payeeKey: "uber", payeeLabel: "Uber", category: null }, // declined: no rule
    ]);
    // Another company's rule for the same payee must not apply here.
    const other = (await seedCompany(db, { name: "Other Co" })).id;
    await db.insert(categoryRules).values({ companyId: other, payeeKey: "trainline", payeeLabel: "Trainline", category: "travel" });

    const result = await ingestBankRows(companyId, [
      {
        accountId,
        rows: [
          parsed("ADOBE *CREATIVE 9999", "2026-11-20"),
          parsed("ADOBE *CREATIVE 9999", "2026-01-20"), // locked period
          parsed("Adobe Creative", "2026-11-21", 5_000), // money in
          parsed("Uber", "2026-11-22"),
          parsed("Trainline", "2026-11-23"),
        ],
      },
    ]);
    expect(result.categorisedByRules).toBe(1);
    const rows = await db
      .select({ c: bankTransactions.counterparty, at: bankTransactions.bookedAt, cat: bankTransactions.spendingCategory })
      .from(bankTransactions)
      .where(eq(bankTransactions.bankAccountId, accountId));
    const cat = (c: string, at: string) => rows.find((r) => r.c === c && r.at === at)!.cat;
    // The rule was saved in lower case before the shared list; payments get the built-in spelling.
    expect(cat("ADOBE *CREATIVE 9999", "2026-11-20")).toBe("Software");
    expect(cat("ADOBE *CREATIVE 9999", "2026-01-20")).toBeNull();
    expect(cat("Adobe Creative", "2026-11-21")).toBeNull();
    expect(cat("Uber", "2026-11-22")).toBeNull();
    expect(cat("Trainline", "2026-11-23")).toBeNull();
  });

  it("still import when the rules fail, leaving the payments for the bookkeeper", async () => {
    await db.insert(categoryRules).values({ companyId, payeeKey: "adobe creative", payeeLabel: "Adobe", category: "software" });
    vi.mocked(rules.applyCategoryRules).mockRejectedValueOnce(new Error("database went away"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await ingestBankRows(companyId, [{ accountId, rows: [parsed("Adobe Creative", "2026-11-20")] }]);
    expect(result).toMatchObject({ inserted: 1, categorisedByRules: 0 });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("bank_category_rules_failed"));
    logged.mockRestore();
  });

  it("keep a category the bank's file already gave them", async () => {
    await db.insert(categoryRules).values({ companyId, payeeKey: "adobe creative", payeeLabel: "Adobe", category: "software" });
    const row = { ...parsed("Adobe Creative", "2026-11-20"), spendingCategory: "office" };
    const result = await ingestBankRows(companyId, [{ accountId, rows: [row] }]);
    expect(result.categorisedByRules).toBe(0);
  });
});

describe("changing and removing rules", () => {
  it("only affects new payments, and only this company's rules", async () => {
    const tx = await pay("Trainline", "2026-11-02", -500, "travel");
    const { ruleId } = await rules.saveCategoryRuleFromTransaction(companyId, userId, tx);
    await rules.updateCategoryRule(companyId, ruleId, "meals");
    expect(await categoryOf(tx)).toBe("travel");
    const [rule] = await db.select().from(categoryRules).where(eq(categoryRules.id, ruleId));
    expect(rule!.category).toBe("Subsistence");

    const other = (await seedCompany(db, { name: "Other Co" })).id;
    await expect(rules.updateCategoryRule(other, ruleId, "travel")).rejects.toThrow("That rule doesn't exist.");
    expect(await rules.deleteCategoryRule(other, ruleId)).toBe(false);
    expect(await rules.deleteCategoryRule(companyId, ruleId)).toBe(true);
    expect(await categoryOf(tx)).toBe("travel");
  });

  it("lists rules as the Settings page shows them", async () => {
    const tx = await pay("Trainline", "2026-11-02", -500, "travel");
    await rules.saveCategoryRuleFromTransaction(companyId, userId, tx);
    const b = await pay("Uber", "2026-11-02", -900, "travel");
    await rules.declineCategoryRuleForTransaction(companyId, userId, b);
    const list = await rules.listCategoryRules(companyId);
    expect(list.map((r) => [r.payeeLabel, r.category, r.createdByName])).toEqual([
      ["Trainline", "travel", "Rules"],
      ["Uber", null, "Rules"],
    ]);
  });
});

describe("the actions", () => {
  it("offer a rule after a category change, and record what Yes changed in the audit log", async () => {
    const tx = await pay("ADOBE *CREATIVE 4412", "2026-11-02");
    const other = await pay("Adobe Creative Cloud", "2026-10-02");
    expect(await updateBankCategory(tx, "software")).toMatchObject({ ok: true });
    const offered = await actions.getCategoryRuleOfferAction(tx);
    expect(offered).toMatchObject({ ok: true, offer: { otherCount: 1, category: "Software" } });

    expect(await actions.saveCategoryRuleAction(tx)).toMatchObject({ ok: true, changed: 1, skippedLocked: 0 });
    expect(await categoryOf(other)).toBe("Software");
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "bank.category_rule.save")));
    expect(entry!.meta).toMatchObject({ category: "Software", changed: 1, changedIds: [other] });
  });

  it("refuse bad ids and people who can't change the books", async () => {
    expect(await actions.saveCategoryRuleAction("nope")).toEqual({ ok: false, error: "We don't know that payment." });
    expect(await actions.deleteCategoryRuleAction(42)).toEqual({ ok: false, error: "That rule doesn't exist." });

    const tx = await pay("Trainline", "2026-11-02", -500, "travel");
    await db.update(users).set({ role: "accountant" }).where(eq(users.id, userId));
    await db.update(companyMemberships).set({ role: "accountant" }).where(eq(companyMemberships.userId, userId));
    expect(await actions.saveCategoryRuleAction(tx)).toMatchObject({ ok: false });
    expect(await actions.getCategoryRuleOfferAction(tx)).toMatchObject({ ok: false });
    expect(await db.select().from(categoryRules)).toEqual([]);
  });

  it("keep a locked company's books locked", async () => {
    const locked = await pay("Trainline", "2026-01-02", -500, "travel");
    await db.update(companies).set({ booksLockedThrough: "2026-12-31" }).where(eq(companies.id, companyId));
    const open = await pay("Trainline", "2027-01-02", -500);
    const result = await actions.saveCategoryRuleAction(open).catch(() => null);
    // No category on the open one yet: nothing to make a rule from.
    expect(result).toMatchObject({ ok: false });
    expect(await categoryOf(locked)).toBe("travel");
  });
});
