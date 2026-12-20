import "server-only";
import { and, asc, eq, ilike, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, categoryRules, users } from "@/db/schema";
import { builtinBankCategory, formatBankCategory } from "@/lib/bank/categories";
import { upsertBankSpendingCategory } from "@/lib/bank/spending-categories";
import { payeeKey } from "@/lib/bookkeeper/learn";
import { isDateLocked } from "@/lib/period-lock";
import { getBooksLockedThrough } from "@/lib/period-lock-queries";
import { rowOfCompany } from "@/lib/tenant-scope";

/** What a rule would do, offered after someone changes one payment's category. */
export type CategoryRuleOffer = {
  transactionId: string;
  payeeLabel: string;
  category: string;
  categoryLabel: string;
  /** Other payments to this payee the rule would change now. */
  otherCount: number;
  /** Other payments it would leave alone because their period is locked. */
  lockedCount: number;
  /** The category an existing rule uses, when this would replace it. */
  replaces: string | null;
};

export class CategoryRuleError extends Error {}

async function getTransaction(companyId: string, transactionId: string) {
  const [row] = await getDb()
    .select({
      id: bankTransactions.id,
      counterparty: bankTransactions.counterparty,
      amountPence: bankTransactions.amountPence,
      spendingCategory: bankTransactions.spendingCategory,
    })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.id, transactionId),
        rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function getRule(companyId: string, key: string) {
  const [row] = await getDb()
    .select()
    .from(categoryRules)
    .where(and(eq(categoryRules.companyId, companyId), eq(categoryRules.payeeKey, key)))
    .limit(1);
  return row ?? null;
}

/**
 * Money out to one payee, by payee key. Narrowed in SQL by the key's first
 * word, then matched exactly the way the bookkeeper matches payees.
 */
async function paymentsToPayee(companyId: string, key: string) {
  const firstWord = key.split(" ")[0]!;
  const rows = await getDb()
    .select({
      id: bankTransactions.id,
      counterparty: bankTransactions.counterparty,
      bookedAt: bankTransactions.bookedAt,
      spendingCategory: bankTransactions.spendingCategory,
    })
    .from(bankTransactions)
    .where(
      and(
        lt(bankTransactions.amountPence, 0),
        isNotNull(bankTransactions.counterparty),
        // The key holds only letters and spaces, so it needs no escaping.
        ilike(bankTransactions.counterparty, `%${firstWord}%`),
        rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId),
      ),
    );
  return rows.filter((r) => payeeKey(r.counterparty) === key);
}

/** The payments a rule would change, and those it would skip as locked. */
async function affectedBy(companyId: string, key: string, category: string, exceptId?: string) {
  const [rows, lockedThrough] = await Promise.all([
    paymentsToPayee(companyId, key),
    getBooksLockedThrough(companyId),
  ]);
  const differing = rows.filter((r) => r.id !== exceptId && r.spendingCategory !== category);
  return {
    open: differing.filter((r) => !isDateLocked(r.bookedAt, lockedThrough)),
    locked: differing.filter((r) => isDateLocked(r.bookedAt, lockedThrough)),
  };
}

/**
 * Whether to offer "Always put this payee in this category?" after someone
 * set one payment's category. No offer for money in, a payment with no
 * payee or category, a payee with the same rule already, or one the person
 * said not to make rules for.
 */
export async function getCategoryRuleOffer(
  companyId: string,
  transactionId: string,
): Promise<CategoryRuleOffer | null> {
  const tx = await getTransaction(companyId, transactionId);
  if (!tx || tx.amountPence >= 0 || !tx.spendingCategory) return null;
  const key = payeeKey(tx.counterparty);
  if (!key) return null;
  const rule = await getRule(companyId, key);
  if (rule && (rule.category === null || rule.category === tx.spendingCategory)) return null;
  const { open, locked } = await affectedBy(companyId, key, tx.spendingCategory, tx.id);
  return {
    transactionId: tx.id,
    payeeLabel: tx.counterparty!.trim(),
    category: tx.spendingCategory,
    categoryLabel: formatBankCategory(tx.spendingCategory),
    otherCount: open.length,
    lockedCount: locked.length,
    replaces: rule?.category ?? null,
  };
}

async function upsertRule(
  companyId: string,
  userId: string,
  key: string,
  label: string,
  category: string | null,
) {
  const [row] = await getDb()
    .insert(categoryRules)
    .values({ companyId, payeeKey: key, payeeLabel: label, category, createdByUserId: userId })
    .onConflictDoUpdate({
      target: [categoryRules.companyId, categoryRules.payeeKey],
      set: { category, payeeLabel: label, updatedAt: new Date() },
    })
    .returning({ id: categoryRules.id });
  return row!.id;
}

/** Set the category on these payments, which must belong to the company. */
/** The built-in spelling of a category, the value itself for the business's own, or null for one that is dropped. */
function canonicalCategory(value: string): string | null {
  const builtin = builtinBankCategory(value);
  return builtin === undefined ? value : builtin;
}

async function setCategory(companyId: string, ids: string[], value: string) {
  const category = canonicalCategory(value);
  if (ids.length === 0 || !category) return;
  await getDb()
    .update(bankTransactions)
    .set({
      spendingCategory: category,
      suggestedCategory: null,
      suggestedCategoryReason: null,
      suggestedCategorySource: null,
    })
    .where(
      and(
        inArray(bankTransactions.id, ids),
        rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId),
      ),
    );
}

export type SavedCategoryRule = {
  ruleId: string;
  payeeKey: string;
  category: string;
  /** Ids of the other payments changed, for the audit log. */
  changedIds: string[];
  skippedLocked: number;
};

/**
 * "Yes": make the payment's payee and category a rule, and change the
 * payee's other payments to match, except any in a locked period.
 */
export async function saveCategoryRuleFromTransaction(
  companyId: string,
  userId: string,
  transactionId: string,
): Promise<SavedCategoryRule> {
  const tx = await getTransaction(companyId, transactionId);
  const key = payeeKey(tx?.counterparty);
  if (!tx || !key || !tx.spendingCategory || tx.amountPence >= 0) {
    throw new CategoryRuleError("There's no payee and category on that payment to make a rule from.");
  }
  const { open, locked } = await affectedBy(companyId, key, tx.spendingCategory, tx.id);
  const ruleId = await upsertRule(companyId, userId, key, tx.counterparty!.trim(), tx.spendingCategory);
  const changedIds = open.map((r) => r.id);
  await setCategory(companyId, changedIds, tx.spendingCategory);
  return { ruleId, payeeKey: key, category: tx.spendingCategory, changedIds, skippedLocked: locked.length };
}

/** "Not for this payee": stop offering a rule for the payment's payee. */
export async function declineCategoryRuleForTransaction(
  companyId: string,
  userId: string,
  transactionId: string,
): Promise<{ ruleId: string; payeeKey: string }> {
  const tx = await getTransaction(companyId, transactionId);
  const key = payeeKey(tx?.counterparty);
  if (!tx || !key) throw new CategoryRuleError("That payment has no payee.");
  const ruleId = await upsertRule(companyId, userId, key, tx.counterparty!.trim(), null);
  return { ruleId, payeeKey: key };
}

export type CategoryRuleRow = {
  id: string;
  payeeKey: string;
  payeeLabel: string;
  category: string | null;
  createdByName: string | null;
  createdAt: Date;
};

/** Every rule, and every payee the company said not to make rules for. */
export async function listCategoryRules(companyId: string): Promise<CategoryRuleRow[]> {
  return getDb()
    .select({
      id: categoryRules.id,
      payeeKey: categoryRules.payeeKey,
      payeeLabel: categoryRules.payeeLabel,
      category: categoryRules.category,
      // Users aren't limited to the company here: whoever made it, even after switching company.
      createdByName: sql<string | null>`coalesce(${users.name}, ${users.email})`,
      createdAt: categoryRules.createdAt,
    })
    .from(categoryRules)
    .leftJoin(users, eq(categoryRules.createdByUserId, users.id))
    .where(eq(categoryRules.companyId, companyId))
    .orderBy(asc(categoryRules.payeeLabel));
}

/**
 * Change a rule's category. Only new payments follow it: earlier ones keep
 * their category, as someone may have set them by hand.
 */
export async function updateCategoryRule(
  companyId: string,
  ruleId: string,
  category: string,
): Promise<{ category: string }> {
  const resolved = await upsertBankSpendingCategory(companyId, category);
  if (!resolved) throw new CategoryRuleError("Choose a category.");
  const updated = await getDb()
    .update(categoryRules)
    .set({ category: resolved, updatedAt: new Date() })
    .where(and(eq(categoryRules.id, ruleId), eq(categoryRules.companyId, companyId)))
    .returning({ id: categoryRules.id });
  if (updated.length === 0) throw new CategoryRuleError("That rule doesn't exist.");
  return { category: resolved };
}

/** Remove a rule, or a "Not for this payee". Payments keep their categories. */
export async function deleteCategoryRule(companyId: string, ruleId: string): Promise<boolean> {
  const deleted = await getDb()
    .delete(categoryRules)
    .where(and(eq(categoryRules.id, ruleId), eq(categoryRules.companyId, companyId)))
    .returning({ id: categoryRules.id });
  return deleted.length > 0;
}

/**
 * Categorise newly imported payments by the company's rules, before the
 * bookkeeper suggests anything. Leaves alone payments already categorised
 * (by the bank's file) and any in a locked period. Returns how many changed.
 */
export async function applyCategoryRules(companyId: string, transactionIds: string[]): Promise<number> {
  if (transactionIds.length === 0) return 0;
  const db = getDb();
  const rules = await db
    .select({ payeeKey: categoryRules.payeeKey, category: categoryRules.category })
    .from(categoryRules)
    .where(and(eq(categoryRules.companyId, companyId), isNotNull(categoryRules.category)));
  if (rules.length === 0) return 0;
  // Rules saved before the shared list may hold another spelling ("software"): write the built-in one.
  const byKey = new Map(
    rules.flatMap((r) => {
      const category = canonicalCategory(r.category!);
      return category ? [[r.payeeKey, category] as const] : [];
    }),
  );

  const [rows, lockedThrough] = await Promise.all([
    db
      .select({
        id: bankTransactions.id,
        counterparty: bankTransactions.counterparty,
        bookedAt: bankTransactions.bookedAt,
      })
      .from(bankTransactions)
      .where(
        and(
          inArray(bankTransactions.id, transactionIds),
          lt(bankTransactions.amountPence, 0),
          isNull(bankTransactions.spendingCategory),
          rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId),
        ),
      ),
    getBooksLockedThrough(companyId),
  ]);

  const byCategory = new Map<string, string[]>();
  for (const row of rows) {
    const key = payeeKey(row.counterparty);
    const category = key ? byKey.get(key) : undefined;
    if (!category || isDateLocked(row.bookedAt, lockedThrough)) continue;
    byCategory.set(category, [...(byCategory.get(category) ?? []), row.id]);
  }
  let changed = 0;
  for (const [category, ids] of byCategory) {
    await setCategory(companyId, ids, category);
    changed += ids.length;
  }
  return changed;
}
