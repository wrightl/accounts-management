import "server-only";
import { and, asc, count, eq, gt, gte, lt, lte, sql, sum, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies, reconciliationMatches } from "@/db/schema";

/** Money out with no confirmed match: not counted as a cost until someone says what it was. */
export type UnexplainedPayment = {
  bankTransactionId: string;
  bookedAt: string;
  payee: string | null;
  /** Positive: what went out. */
  amountPence: number;
  /** The bank label, which becomes the expense's category where it can. */
  spendingCategory: string | null;
  /** Alfa has suggested a record for it, so recording a new expense could count it twice. */
  hasSuggestion: boolean;
  /** In a period whose books are locked, so it can't be changed. */
  locked: boolean;
};

export type UnexplainedBankLines = {
  /** The first few, those that can be dealt with now before any that are locked. */
  payments: UnexplainedPayment[];
  out: { count: number; pence: number };
  in: { count: number; pence: number };
};

/** This company's bank lines between two dates that nobody has matched or explained. */
export async function getUnexplainedBankLines(
  companyId: string,
  range: { from: string; to: string },
  limit: number,
): Promise<UnexplainedBankLines> {
  const db = getDb();
  const matchExists = (confirmed: boolean) => sql<boolean>`exists (
    select 1 from ${reconciliationMatches}
    where ${reconciliationMatches.bankTransactionId} = ${bankTransactions.id}
      and ${reconciliationMatches.confirmed} = ${confirmed}
  )`;
  const unexplained = (direction: SQL) =>
    and(
      gte(bankTransactions.bookedAt, range.from),
      lte(bankTransactions.bookedAt, range.to),
      direction,
      sql`not ${matchExists(true)}`,
    );
  const total = async (direction: SQL) => {
    const [row] = await db
      .select({ count: count(), pence: sum(bankTransactions.amountPence).mapWith(Number) })
      .from(bankTransactions)
      .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
      .where(and(eq(bankAccounts.companyId, companyId), unexplained(direction)));
    return { count: row?.count ?? 0, pence: Math.abs(row?.pence ?? 0) };
  };

  const locked = sql<boolean>`coalesce(${bankTransactions.bookedAt} <= ${companies.booksLockedThrough}, false)`;
  const [rows, out, incoming] = await Promise.all([
    db
      .select({
        bankTransactionId: bankTransactions.id,
        bookedAt: bankTransactions.bookedAt,
        counterparty: bankTransactions.counterparty,
        description: bankTransactions.description,
        reference: bankTransactions.reference,
        amountPence: bankTransactions.amountPence,
        spendingCategory: bankTransactions.spendingCategory,
        hasSuggestion: matchExists(false),
        locked,
      })
      .from(bankTransactions)
      .innerJoin(bankAccounts, eq(bankTransactions.bankAccountId, bankAccounts.id))
      .innerJoin(companies, eq(companies.id, bankAccounts.companyId))
      .where(and(eq(bankAccounts.companyId, companyId), unexplained(lt(bankTransactions.amountPence, 0))))
      .orderBy(asc(locked), asc(bankTransactions.bookedAt), asc(bankTransactions.id))
      .limit(limit),
    total(lt(bankTransactions.amountPence, 0)),
    total(gt(bankTransactions.amountPence, 0)),
  ]);

  return {
    payments: rows.map(({ counterparty, description, reference, ...r }) => ({
      ...r,
      payee: counterparty ?? description ?? reference,
      amountPence: -r.amountPence,
    })),
    out,
    in: incoming,
  };
}
