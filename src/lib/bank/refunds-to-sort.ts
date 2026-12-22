import "server-only";
import { and, asc, count, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies, reconciliationMatches } from "@/db/schema";
import { REFUND_INCOME_CATEGORY } from "@/lib/bank/credit-explain";
import { refundCategoryName } from "@/lib/categories/catalogue";
import { bankTransactionOfCompany } from "@/lib/tenant-scope";

/**
 * Refunds explained as other income before the "Refund of" choice existed, or
 * through a route that doesn't ask for it. Until someone names the cost they
 * refund, they count as income.
 */
export type RefundToSort = {
  bankTransactionId: string;
  bookedAt: string;
  counterparty: string | null;
  description: string | null;
  amountPence: number;
  /** In a period whose books are locked, so it can't be changed. */
  locked: boolean;
};

/** A confirmed Refund with no cost named yet. */
const stillToSort: SQL = and(
  eq(reconciliationMatches.matchType, "other_income"),
  eq(reconciliationMatches.confirmed, true),
  sql`lower(${reconciliationMatches.incomeCategory}) = ${REFUND_INCOME_CATEGORY.toLowerCase()}`,
  isNull(reconciliationMatches.refundCategory),
)!;

function inRange(range?: { from: string; to: string }): SQL[] {
  return range ? [gte(bankTransactions.bookedAt, range.from), lte(bankTransactions.bookedAt, range.to)] : [];
}

/** This company's refunds still to sort, oldest first, optionally within dates. */
export async function listRefundsToSort(
  companyId: string,
  range?: { from: string; to: string },
): Promise<RefundToSort[]> {
  const rows = await getDb()
    .select({
      bankTransactionId: bankTransactions.id,
      bookedAt: bankTransactions.bookedAt,
      counterparty: bankTransactions.counterparty,
      description: bankTransactions.description,
      amountPence: bankTransactions.amountPence,
      locked: sql<boolean>`coalesce(${bankTransactions.bookedAt} <= ${companies.booksLockedThrough}, false)`,
    })
    .from(reconciliationMatches)
    .innerJoin(bankTransactions, eq(reconciliationMatches.bankTransactionId, bankTransactions.id))
    .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
    .innerJoin(companies, eq(companies.id, bankAccounts.companyId))
    .where(and(eq(bankAccounts.companyId, companyId), stillToSort, ...inRange(range)))
    .orderBy(asc(bankTransactions.bookedAt), asc(bankTransactions.id));
  return rows.map((r) => ({ ...r, locked: Boolean(r.locked) }));
}

/** Outside the period whose books are locked, so it can still be changed. Needs `companies` joined. */
const notLocked: SQL = sql`(${companies.booksLockedThrough} is null or ${bankTransactions.bookedAt} > ${companies.booksLockedThrough})`;

/**
 * How many refunds someone can sort now. Leaves out any in a locked period,
 * which {@link sortRefunds} refuses, so a reminder built on this can be cleared.
 */
export async function countRefundsToSort(
  companyId: string,
  range?: { from: string; to: string },
): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(reconciliationMatches)
    .innerJoin(bankTransactions, eq(reconciliationMatches.bankTransactionId, bankTransactions.id))
    .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
    .innerJoin(companies, eq(companies.id, bankAccounts.companyId))
    .where(and(eq(bankAccounts.companyId, companyId), stillToSort, notLocked, ...inRange(range)));
  return row?.total ?? 0;
}

export type SortRefundsResult =
  | { ok: true; saved: number; skipped: number }
  | { ok: false; error: string };

/**
 * Name the cost each refund reduces. Only a refund that is still to sort and
 * outside the locked period changes, checked in the same statement as the
 * write, so a choice someone else saved first is kept.
 */
export async function sortRefunds(
  companyId: string,
  items: ReadonlyArray<{ bankTransactionId: string; refundCategory: string }>,
): Promise<SortRefundsResult> {
  const chosen = new Map<string, string>();
  for (const item of items) {
    const category = refundCategoryName(item.refundCategory);
    if (!category) return { ok: false, error: "Choose which cost each refund reduces" };
    chosen.set(item.bankTransactionId, category);
  }
  if (chosen.size === 0) return { ok: false, error: "Choose which cost each refund reduces" };

  const db = getDb();
  const saved = await db.transaction(async (tx) => {
    let total = 0;
    for (const [bankTransactionId, refundCategory] of chosen) {
      const open = tx
        .select({ id: bankTransactions.id })
        .from(bankTransactions)
        .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
        .innerJoin(companies, eq(companies.id, bankAccounts.companyId))
        .where(
          and(
            eq(bankTransactions.id, bankTransactionId),
            eq(bankAccounts.companyId, companyId),
            notLocked,
          ),
        );
      const updated = await tx
        .update(reconciliationMatches)
        .set({ refundCategory })
        .where(
          and(
            inArray(reconciliationMatches.bankTransactionId, open),
            bankTransactionOfCompany(reconciliationMatches.bankTransactionId, companyId),
            stillToSort,
          ),
        )
        .returning({ id: reconciliationMatches.id });
      total += updated.length > 0 ? 1 : 0;
    }
    return total;
  });
  return { ok: true, saved, skipped: chosen.size - saved };
}
