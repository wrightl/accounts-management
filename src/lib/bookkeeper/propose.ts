import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies } from "@/db/schema";
import { bankCategorySelectOptions, formatBankCategory, isKnownBankCategory } from "@/lib/bank/categories";
import { listBankSpendingCategoryNames, upsertBankSpendingCategory } from "@/lib/bank/spending-categories";
import { learnCategories, suggestFromHistory } from "@/lib/bookkeeper/learn";
import { formatGBP } from "@/lib/money";
import { isDateLocked } from "@/lib/period-lock";
import { getBooksLockedThrough } from "@/lib/period-lock-queries";
import { rowOfCompany } from "@/lib/tenant-scope";

/** Most payments proposed or changed in one go, so the person can check each. */
export const PROPOSAL_LIMIT = 50;

export type CategoryProposal = {
  id: string;
  date: string;
  payee: string | null;
  reference: string | null;
  amount: string;
  /** What Alfa thinks it is, or null when it can't tell. */
  suggestion: { category: string; label: string; reason: string } | null;
};

/**
 * Uncategorised money out, newest first, each with a suggested category where
 * there is one: a suggestion the bookkeeper already made, else the company's
 * own earlier choices for the payee. Reads only, and asks no AI model, so it
 * costs nothing. Payments in a locked period are left out, as they can't be changed.
 */
export async function proposeBankCategories(
  companyId: string,
  limit: number,
): Promise<{
  payments: CategoryProposal[];
  uncategorised: number;
  locked: number;
  categories: Array<{ value: string; label: string }>;
}> {
  const db = getDb();
  const ofCompany = rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId);
  const [rows, history, custom, lockedThrough] = await Promise.all([
    db
      .select({
        id: bankTransactions.id,
        bookedAt: bankTransactions.bookedAt,
        counterparty: bankTransactions.counterparty,
        reference: bankTransactions.reference,
        amountPence: bankTransactions.amountPence,
        suggested: bankTransactions.suggestedCategory,
        reason: bankTransactions.suggestedCategoryReason,
      })
      .from(bankTransactions)
      .where(and(ofCompany, lt(bankTransactions.amountPence, 0), isNull(bankTransactions.spendingCategory)))
      .orderBy(desc(bankTransactions.bookedAt), desc(bankTransactions.id)),
    db
      .select({ counterparty: bankTransactions.counterparty, spendingCategory: bankTransactions.spendingCategory })
      .from(bankTransactions)
      .where(and(ofCompany, lt(bankTransactions.amountPence, 0), isNotNull(bankTransactions.spendingCategory))),
    listBankSpendingCategoryNames(companyId),
    getBooksLockedThrough(companyId),
  ]);

  const open = rows.filter((r) => !isDateLocked(r.bookedAt, lockedThrough));
  const learned = learnCategories(history);
  const payments = open.slice(0, limit).map((r): CategoryProposal => {
    const hit = r.suggested
      ? { category: r.suggested, reason: r.reason ?? "Suggested by Alfa's bookkeeper." }
      : suggestFromHistory(r.counterparty, learned);
    return {
      id: r.id,
      date: r.bookedAt,
      payee: r.counterparty,
      reference: r.reference,
      amount: formatGBP(-r.amountPence),
      suggestion: hit ? { ...hit, label: formatBankCategory(hit.category) } : null,
    };
  });
  return {
    payments,
    uncategorised: open.length,
    locked: rows.length - open.length,
    categories: bankCategorySelectOptions(custom),
  };
}

export type CategoriseOutcome = {
  changed: Array<{ id: string; category: string }>;
  skipped: Array<{ id: string; why: string }>;
};

/**
 * Set the categories the person accepted. Each must be one of the company's
 * categories, and the payment must be the company's money out, uncategorised and in an
 * open period at the moment it's written: the update itself checks both, so a
 * category someone sets meanwhile, or a lock date moved meanwhile, wins. A
 * payment that can't be saved is reported as skipped rather than stopping the rest.
 */
export async function applyBankCategories(
  companyId: string,
  choices: Array<{ id: string; category: string }>,
): Promise<CategoriseOutcome> {
  const ids = [...new Set(choices.map((c) => c.id))].slice(0, PROPOSAL_LIMIT);
  const db = getDb();
  const ofCompany = rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId);
  const [rows, custom] = await Promise.all([
    ids.length === 0
      ? []
      : db
          .select({ id: bankTransactions.id, amountPence: bankTransactions.amountPence })
          .from(bankTransactions)
          .where(and(inArray(bankTransactions.id, ids), ofCompany)),
    listBankSpendingCategoryNames(companyId),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const outcome: CategoriseOutcome = { changed: [], skipped: [] };
  const allowed = new Set(ids);
  const seen = new Set<string>();
  for (const choice of choices) {
    if (seen.has(choice.id) || !allowed.has(choice.id)) continue;
    seen.add(choice.id);
    const category = canonicalCategory(choice.category, custom);
    const row = byId.get(choice.id);
    if (!row) {
      outcome.skipped.push({ id: choice.id, why: "Not one of this company's bank payments." });
      continue;
    }
    if (row.amountPence >= 0) {
      outcome.skipped.push({ id: row.id, why: "Money in, so it doesn't take a spending category." });
      continue;
    }
    if (!category) {
      outcome.skipped.push({ id: choice.id, why: `"${choice.category}" isn't one of the company's categories.` });
      continue;
    }
    try {
      const stored = await upsertBankSpendingCategory(companyId, category);
      const [updated] = await db
        .update(bankTransactions)
        // As a manual choice does: replaces any pending suggestion, and teaches future ones.
        .set({
          spendingCategory: stored,
          suggestedCategory: null,
          suggestedCategoryReason: null,
          suggestedCategorySource: null,
        })
        .where(
          and(
            eq(bankTransactions.id, row.id),
            ofCompany,
            lt(bankTransactions.amountPence, 0),
            isNull(bankTransactions.spendingCategory),
            sql`not exists (select 1 from ${companies} where ${companies.id} = ${companyId} and ${companies.booksLockedThrough} >= ${bankTransactions.bookedAt})`,
          ),
        )
        .returning({ id: bankTransactions.id });
      if (updated) {
        outcome.changed.push({ id: row.id, category: stored ?? category });
        continue;
      }
      // Nothing written: say why, from how the payment is now.
      const [now] = await db
        .select({ category: bankTransactions.spendingCategory })
        .from(bankTransactions)
        .where(and(eq(bankTransactions.id, row.id), ofCompany));
      outcome.skipped.push({
        id: row.id,
        why: now?.category
          ? `Already in ${formatBankCategory(now.category)}.`
          : "In a locked period, so it can't be changed.",
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "assistant_categorise_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      outcome.skipped.push({ id: row.id, why: "Couldn't be saved just now. Try this one again." });
    }
  }
  return outcome;
}

/** The stored value for a category given by value or label, or null if it isn't one. */
function canonicalCategory(given: string, custom: readonly string[]): string | null {
  const wanted = given.trim().toLowerCase();
  if (!wanted) return null;
  for (const option of bankCategorySelectOptions(custom)) {
    if (option.value.toLowerCase() === wanted || option.label.toLowerCase() === wanted) return option.value;
  }
  return isKnownBankCategory(given.trim()) ? given.trim() : null;
}
