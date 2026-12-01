import "server-only";
import { and, eq } from "drizzle-orm";
import { companies, directorLoanEntries } from "@/db/schema";
import { formatIsoDateUk } from "@/lib/dates";
import type { Tx } from "@/lib/invoices/allocate";

/**
 * Write the opening position at the last year end before Alfa's records:
 * retained earnings and each director's loan balance, replacing any already
 * set. A null date clears them. Shared by the opening balances form and the
 * trial balance import, so both leave the books the same way.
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
): Promise<void> {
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
}
