import "server-only";
import { and, eq, gt, inArray } from "drizzle-orm";
import {
  bankAccounts,
  companies,
  directorLoanEntries,
  expenses,
  openingBalanceLines,
} from "@/db/schema";
import { formatIsoDateUk } from "@/lib/dates";
import type { Tx } from "@/lib/invoices/allocate";
import { formatExpenseRef } from "@/lib/references";

/**
 * Remove an imported trial balance: its stored lines, and the opening
 * balance it set on each bank account, except those in `keepBankAccountIds`
 * (which the caller is about to set again). Used when a new import replaces
 * it, and when the opening balances form changes the position it set.
 */
export async function clearImportedTrialBalance(
  tx: Tx,
  companyId: string,
  keepBankAccountIds: readonly string[] = [],
): Promise<void> {
  const earlier = await tx
    .selectDistinct({ id: openingBalanceLines.bankAccountId })
    .from(openingBalanceLines)
    .where(and(eq(openingBalanceLines.companyId, companyId), eq(openingBalanceLines.kind, "bank")));
  const keep = new Set(keepBankAccountIds);
  const dropped = earlier.flatMap((r) => (r.id && !keep.has(r.id) ? [r.id] : []));
  if (dropped.length > 0) {
    await tx
      .update(bankAccounts)
      .set({ openingBalancePence: null, openingBalanceDate: null })
      .where(and(inArray(bankAccounts.id, dropped), eq(bankAccounts.companyId, companyId)));
  }
  await tx.delete(openingBalanceLines).where(eq(openingBalanceLines.companyId, companyId));
}

/**
 * Write the opening position at the last year end before Alfa's records:
 * retained earnings and each director's loan balance, replacing any already
 * set. A null date clears them. Shared by the opening balances form and the
 * trial balance import, so both leave the books the same way.
 *
 * Claims settled as included in the old balances, but dated after the new ones,
 * are owed again. Returns their references.
 */
export async function writeOpeningBalances(
  tx: Tx,
  input: {
    companyId: string;
    userId: string;
    asAt: string | null;
    reservesPence: number;
    /** Left as it is when not given. */
    associatedCompanies?: number;
    /** Signed: positive when the company owes the director. */
    directorBalances: readonly { userId: string; pence: number }[];
  },
): Promise<string[]> {
  const { companyId, asAt } = input;
  await tx
    .update(companies)
    .set({
      openingBalancesAsAt: asAt,
      openingReservesPence: asAt ? input.reservesPence : null,
      ...(input.associatedCompanies != null ? { associatedCompanies: input.associatedCompanies } : {}),
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));
  await tx
    .delete(directorLoanEntries)
    .where(and(eq(directorLoanEntries.companyId, companyId), eq(directorLoanEntries.kind, "opening")));
  const balances = input.directorBalances.filter((d) => d.pence !== 0);
  if (asAt && balances.length > 0) {
    await tx.insert(directorLoanEntries).values(
      balances.map((d) => ({
        companyId,
        directorUserId: d.userId,
        kind: "opening" as const,
        entryDate: asAt,
        amountPence: d.pence,
        description: `Opening balance at ${formatIsoDateUk(asAt)}`,
        createdByUserId: input.userId,
      })),
    );
  }
  const owedAgain = await tx
    .update(expenses)
    .set({ status: "reimbursable" })
    .where(
      and(
        eq(expenses.companyId, companyId),
        eq(expenses.status, "in_opening_balance"),
        asAt ? gt(expenses.spentAt, asAt) : undefined,
      ),
    )
    .returning({ refNumber: expenses.refNumber });
  return owedAgain.map((e) => formatExpenseRef(e.refNumber)).sort();
}
