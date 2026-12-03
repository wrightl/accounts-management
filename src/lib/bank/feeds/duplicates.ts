import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { bankTransactions } from "@/db/schema";
import { fuzzySimilarity } from "@/lib/bank/fuzzy";
import { bankTransactionOfCompany } from "@/lib/tenant-scope";

/** How alike two counterparties must be (0 to 100) to call rows the same. */
const SIMILAR_COUNTERPARTY = 60;

function label(row: { counterparty: string | null; description: string | null }): string | null {
  return row.counterparty ?? row.description;
}

/**
 * Flag feed rows that look like a row already imported from a CSV on the same
 * account: same date, same amount and a similar counterparty. The feed start
 * date normally stops any overlap; this catches what slips through, such as a
 * start date moved earlier or a CSV uploaded after the feed was linked. Rows
 * are only flagged for someone to review, never removed. Each CSV row is
 * paired with at most one feed row, so two genuine identical payments on one
 * day aren't both flagged against the same line.
 */
export async function flagPossibleDuplicates(
  companyId: string,
  bankAccountId: string,
  feedRowIds: string[],
): Promise<number> {
  if (feedRowIds.length === 0) return 0;
  const db = getDb();

  const feedRows = await db
    .select({
      id: bankTransactions.id,
      bookedAt: bankTransactions.bookedAt,
      amountPence: bankTransactions.amountPence,
      counterparty: bankTransactions.counterparty,
      description: bankTransactions.description,
    })
    .from(bankTransactions)
    .where(
      and(
        inArray(bankTransactions.id, feedRowIds),
        eq(bankTransactions.bankAccountId, bankAccountId),
        bankTransactionOfCompany(bankTransactions.id, companyId),
      ),
    );
  if (feedRows.length === 0) return 0;

  const dates = [...new Set(feedRows.map((r) => r.bookedAt))];
  const csvRows = await db
    .select({
      id: bankTransactions.id,
      bookedAt: bankTransactions.bookedAt,
      amountPence: bankTransactions.amountPence,
      counterparty: bankTransactions.counterparty,
      description: bankTransactions.description,
    })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.bankAccountId, bankAccountId),
        inArray(bankTransactions.bookedAt, dates),
        // Rows that didn't come from a feed.
        sql`(${bankTransactions.raw} ->> 'plaid_transaction_id') is null`,
        bankTransactionOfCompany(bankTransactions.id, companyId),
      ),
    )
    .orderBy(bankTransactions.createdAt);

  const used = new Set<string>();
  let flagged = 0;
  for (const feed of feedRows) {
    const match = csvRows.find((csv) => {
      if (used.has(csv.id)) return false;
      if (csv.bookedAt !== feed.bookedAt || csv.amountPence !== feed.amountPence) return false;
      const a = label(feed);
      const b = label(csv);
      // A row with no name to compare on still counts when date and amount agree.
      return !a || !b || fuzzySimilarity(a, b) >= SIMILAR_COUNTERPARTY;
    });
    if (!match) continue;
    used.add(match.id);
    await db
      .update(bankTransactions)
      .set({ possibleDuplicateOfId: match.id })
      .where(
        and(
          eq(bankTransactions.id, feed.id),
          isNull(bankTransactions.possibleDuplicateOfId),
          bankTransactionOfCompany(bankTransactions.id, companyId),
        ),
      );
    flagged++;
  }
  return flagged;
}

/** Someone checked a flagged row and it isn't a duplicate. */
export async function clearPossibleDuplicate(companyId: string, bankTransactionId: string): Promise<boolean> {
  const rows = await getDb()
    .update(bankTransactions)
    .set({ possibleDuplicateOfId: null })
    .where(
      and(eq(bankTransactions.id, bankTransactionId), bankTransactionOfCompany(bankTransactions.id, companyId)),
    )
    .returning({ id: bankTransactions.id });
  return rows.length > 0;
}
