import "server-only";
import { and, count, desc, eq, gte, inArray, isNotNull, lt, sql, sum } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies, invoices, payments, reconciliationMatches } from "@/db/schema";
import { loadOpenInvoiceBalances } from "@/lib/bank/queries";
import { matchOfCompany } from "@/lib/bank/match-scope";
import { addDays } from "@/lib/demo/calendar";
import { rowOfCompany } from "@/lib/tenant-scope";
import { demoProfileFor } from "@/lib/demo/story";
import { PENDING_RECEIPT_PENCE, PENDING_RECEIPT_SUPPLIER, type SampleStatementInput } from "@/lib/demo/bank-csv";

/** Rows read for the duplicates, in case the newest can't be copied. */
const RECENT_ROWS = 10;
const SUPPLIERS = 12;
/**
 * Invoices due longer ago than this aren't offered: matching only looks 90
 * days either side of the due date, so their payment would suggest nothing.
 */
const INVOICE_DUE_WITHIN_DAYS = 60;
/** How far back the bank may already hold the pending receipt's card payment. */
const RECEIPT_LOOKBACK_DAYS = 14;

/** What the sample statement is built from, read from the company's books. */
export async function loadSampleStatementInput(companyId: string, today: string): Promise<SampleStatementInput> {
  const db = getDb();
  const [company] = await db
    .select({ entityType: companies.entityType })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);

  const [account] = await db
    .select({ id: bankAccounts.id, openingBalancePence: bankAccounts.openingBalancePence })
    .from(bankAccounts)
    .where(and(eq(bankAccounts.companyId, companyId), eq(bankAccounts.provider, "starling")))
    .limit(1);

  const accountId = account?.id;

  const [openInvoices, totals, suppliers, recent, receiptInBank] = await Promise.all([
    loadOpenInvoiceBalances(getDb(), companyId),
    accountId
      ? db
          .select({ total: sum(bankTransactions.amountPence).mapWith(Number) })
          .from(bankTransactions)
          .innerJoin(bankAccounts, and(eq(bankTransactions.bankAccountId, bankAccounts.id), eq(bankAccounts.companyId, companyId)))
          .where(eq(bankAccounts.id, accountId))
      : Promise.resolve([{ total: 0 }]),
    accountId
      ? db
          .select({
            counterparty: bankTransactions.counterparty,
            payments: count(),
            typicalPence: sql<number>`round(avg(abs(${bankTransactions.amountPence})))`.mapWith(Number),
          })
          .from(bankTransactions)
          .innerJoin(bankAccounts, and(eq(bankTransactions.bankAccountId, bankAccounts.id), eq(bankAccounts.companyId, companyId)))
          .where(
            and(
              eq(bankAccounts.id, accountId),
              lt(bankTransactions.amountPence, 0),
              eq(bankTransactions.description, "CARD PAYMENT"),
              isNotNull(bankTransactions.spendingCategory),
              isNotNull(bankTransactions.counterparty),
            ),
          )
          .groupBy(bankTransactions.counterparty)
          .having(sql`count(*) >= 2`)
          .orderBy(desc(count()), bankTransactions.counterparty)
          .limit(SUPPLIERS)
      : Promise.resolve([]),
    accountId
      ? db
          .select({ externalId: bankTransactions.externalId, raw: bankTransactions.raw })
          .from(bankTransactions)
          .innerJoin(bankAccounts, and(eq(bankTransactions.bankAccountId, bankAccounts.id), eq(bankAccounts.companyId, companyId)))
          .where(eq(bankAccounts.id, accountId))
          .orderBy(desc(bankTransactions.bookedAt), desc(bankTransactions.createdAt), desc(bankTransactions.id))
          .limit(RECENT_ROWS)
      : Promise.resolve([]),
    accountId
      ? db
          .select({ id: bankTransactions.id })
          .from(bankTransactions)
          .innerJoin(bankAccounts, and(eq(bankTransactions.bankAccountId, bankAccounts.id), eq(bankAccounts.companyId, companyId)))
          .where(
            and(
              eq(bankAccounts.id, accountId),
              eq(bankTransactions.counterparty, PENDING_RECEIPT_SUPPLIER),
              eq(bankTransactions.amountPence, -PENDING_RECEIPT_PENCE),
              gte(bankTransactions.bookedAt, addDays(today, -RECEIPT_LOOKBACK_DAYS)),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  // Only invoices a payment would be suggested for: due recently, not
  // already matched or suggested for another bank line, and not owing an
  // amount already received (a retainer), which matching would take for
  // that earlier payment.
  const dueFrom = addDays(today, -INVOICE_DUE_WITHIN_DAYS);
  const recentInvoices = openInvoices.filter((i) => (i.dueDate ?? i.issueDate ?? "") >= dueFrom);
  const [alreadyMatched, receivedAmounts] = recentInvoices.length
    ? await Promise.all([
        db
          .select({ invoiceId: reconciliationMatches.invoiceId })
          .from(reconciliationMatches)
          .where(
            and(
              inArray(
                reconciliationMatches.invoiceId,
                recentInvoices.map((i) => i.id),
              ),
              matchOfCompany(companyId),
            ),
          ),
        db
          .selectDistinct({ amountPence: payments.amountPence })
          .from(payments)
          .where(
            and(
              inArray(
                payments.amountPence,
                recentInvoices.map((i) => i.balancePence),
              ),
              rowOfCompany(payments.invoiceId, invoices, companyId),
            ),
          ),
      ])
    : [[], []];
  const received = new Set(receivedAmounts.map((p) => p.amountPence));
  const matched = new Set(alreadyMatched.map((m) => m.invoiceId));

  return {
    companyId,
    today,
    profile: demoProfileFor(company?.entityType),
    openInvoices: recentInvoices.filter((i) => !matched.has(i.id) && !received.has(i.balancePence)).map((i) => ({ number: i.number, clientName: i.clientName, balancePence: i.balancePence })),
    balancePence: (account?.openingBalancePence ?? 0) + (totals[0]?.total ?? 0),
    suppliers: suppliers.flatMap((s) =>
      s.counterparty ? [{ counterparty: s.counterparty, typicalPence: s.typicalPence }] : [],
    ),
    recent,
    pendingReceiptInBank: receiptInBank.length > 0,
  };
}
