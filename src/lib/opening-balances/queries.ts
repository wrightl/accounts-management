import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, invoices, openingBalanceLines, payments, users } from "@/db/schema";
import { invoiceInPack } from "@/lib/accountant/record-scope";
import { rowOfCompany } from "@/lib/tenant-scope";
import { londonDate } from "@/lib/year-end/data";
import type { TrialBalanceContext } from "@/lib/opening-balances/trial-balance";

/** The company's bank accounts and people, for matching trial balance lines to them. */
export async function trialBalanceContext(companyId: string): Promise<TrialBalanceContext> {
  const db = getDb();
  const [banks, people] = await Promise.all([
    db
      .select({ id: bankAccounts.id, name: bankAccounts.name })
      .from(bankAccounts)
      .where(eq(bankAccounts.companyId, companyId))
      .orderBy(asc(bankAccounts.name)),
    // The same people the opening balances form offers as directors.
    db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.companyId, companyId))
      .orderBy(asc(users.name)),
  ]);
  return {
    bankAccounts: banks,
    directors: people.map((p) => ({ id: p.id, name: p.name?.trim() || p.email })),
  };
}

/**
 * What customers owed at the end of `asAt` by Alfa's invoices: the sterling
 * gross of invoices issued by then, less payments received by then. Credit
 * notes and write-offs are left out, so it is a check figure for the trial
 * balance's debtors rather than the year-end pack's.
 */
export async function invoicesOwedAt(companyId: string, asAt: string): Promise<number> {
  const db = getDb();
  const issuedBy = and(eq(invoices.companyId, companyId), invoiceInPack, lte(invoices.issueDate, asAt));
  const [[gross], [paid]] = await Promise.all([
    db
      .select({ pence: sql<number>`coalesce(sum(${invoices.grossPence}), 0)::int` })
      .from(invoices)
      .where(issuedBy),
    db
      .select({ pence: sql<number>`coalesce(sum(${payments.amountPence}), 0)::int` })
      .from(payments)
      .where(
        and(
          rowOfCompany(payments.invoiceId, invoices, companyId),
          sql`${payments.invoiceId} in (select ${invoices.id} from ${invoices} where ${issuedBy})`,
          lte(londonDate(payments.receivedAt), asAt),
        ),
      ),
  ]);
  return (gross?.pence ?? 0) - (paid?.pence ?? 0);
}

export type StoredOpeningLine = typeof openingBalanceLines.$inferSelect;

/** The trial balance lines saved for the company's opening position, in file order. */
export async function getOpeningBalanceLines(companyId: string): Promise<StoredOpeningLine[]> {
  return getDb()
    .select()
    .from(openingBalanceLines)
    .where(eq(openingBalanceLines.companyId, companyId))
    .orderBy(asc(openingBalanceLines.position));
}
