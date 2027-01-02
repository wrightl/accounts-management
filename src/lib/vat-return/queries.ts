import "server-only";
import { and, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, creditNoteLineItems, creditNotes, expenses, invoiceLineItems, invoices } from "@/db/schema";
import { expenseCountsAsCost } from "@/lib/expenses/accounts-scope";
import type { VatAccountingScheme } from "@/db/schema";
import { creditNoteCountsInAccounts, invoiceCountsInAccounts } from "@/lib/invoices/accounts-scope";
import {
  computeVatReturn,
  type VatDocumentInput,
  type VatExpenseInput,
  type VatLineInput,
  type VatReturn,
} from "@/lib/vat-return/calc";

export type VatReturnResult =
  | ({ ok: true; periodStart: string; periodEnd: string } & VatReturn)
  | { ok: false; reason: "not_vat_registered" }
  | { ok: false; reason: "unsupported_scheme"; scheme: Exclude<VatAccountingScheme, "standard"> };

function toLine(l: {
  taxCode: VatLineInput["taxCode"];
  quantity: number;
  unitPricePence: number;
  vatRate: number;
  discountPercent: number;
  taxCodeNeedsReview: boolean;
}): VatLineInput {
  return {
    taxCode: l.taxCode,
    quantity: Number(l.quantity),
    unitPricePence: l.unitPricePence,
    vatRate: l.vatRate,
    discountPercent: Number(l.discountPercent),
    needsReview: l.taxCodeNeedsReview,
  };
}

/**
 * The nine-box VAT return for a period, from the company's issued invoices,
 * credit notes and expenses in it. The same documents as the VAT summary on
 * the Reports page, so Boxes 1 and 4 match its output and input VAT apart
 * from VAT Alfa accounts for itself on reverse charge and postponed import
 * VAT purchases.
 */
export async function getVatReturn(
  companyId: string,
  period: { periodStart: string; periodEnd: string },
): Promise<VatReturnResult> {
  const { periodStart: from, periodEnd: to } = period;
  const db = getDb();
  const [company] = await db
    .select({ vatRegistered: companies.vatRegistered, scheme: companies.vatAccountingScheme })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!company?.vatRegistered) return { ok: false, reason: "not_vat_registered" };
  if (company.scheme !== "standard") return { ok: false, reason: "unsupported_scheme", scheme: company.scheme };

  const invoiceRows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      date: invoices.issueDate,
      netPence: invoices.netPence,
      vatPence: invoices.vatPence,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        notInArray(invoices.status, ["draft", "void"]),
        invoiceCountsInAccounts,
        gte(invoices.issueDate, from),
        lte(invoices.issueDate, to),
      ),
    )
    .orderBy(invoices.issueDate, invoices.number);

  const invoiceLines = invoiceRows.length
    ? await db
        .select({ invoiceId: invoiceLineItems.invoiceId, ...pick(invoiceLineItems) })
        .from(invoiceLineItems)
        .innerJoin(invoices, eq(invoices.id, invoiceLineItems.invoiceId))
        .where(
          and(
            eq(invoices.companyId, companyId),
            inArray(
              invoiceLineItems.invoiceId,
              invoiceRows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(invoiceLineItems.position)
    : [];

  const creditRows = await db
    .select({
      id: creditNotes.id,
      number: creditNotes.number,
      date: creditNotes.issueDate,
      netPence: creditNotes.netPence,
      vatPence: creditNotes.vatPence,
    })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.companyId, companyId),
        eq(creditNotes.status, "issued"),
        creditNoteCountsInAccounts(creditNotes.issueDate),
        gte(creditNotes.issueDate, from),
        lte(creditNotes.issueDate, to),
      ),
    )
    .orderBy(creditNotes.issueDate, creditNotes.number);

  const creditLines = creditRows.length
    ? await db
        .select({ creditNoteId: creditNoteLineItems.creditNoteId, ...pick(creditNoteLineItems) })
        .from(creditNoteLineItems)
        .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLineItems.creditNoteId))
        .where(
          and(
            eq(creditNotes.companyId, companyId),
            inArray(
              creditNoteLineItems.creditNoteId,
              creditRows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(creditNoteLineItems.position)
    : [];

  const expenseRows = await db
    .select({
      id: expenses.id,
      description: expenses.description,
      date: expenses.spentAt,
      amountPence: expenses.amountPence,
      vatPence: expenses.vatPence,
      taxCode: expenses.taxCode,
      needsReview: expenses.taxCodeNeedsReview,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.companyId, companyId),
        expenseCountsAsCost,
        gte(expenses.spentAt, from),
        lte(expenses.spentAt, to),
      ),
    )
    .orderBy(expenses.spentAt);

  const linesBy = <K extends string>(rows: Array<Record<K, string> & Parameters<typeof toLine>[0]>, key: K) => {
    const map = new Map<string, VatLineInput[]>();
    for (const r of rows) {
      const list = map.get(r[key]) ?? [];
      list.push(toLine(r));
      map.set(r[key], list);
    }
    return map;
  };
  const byInvoice = linesBy(invoiceLines, "invoiceId");
  const byCredit = linesBy(creditLines, "creditNoteId");

  const documents: VatDocumentInput[] = [
    ...invoiceRows.map((r) => ({
      kind: "invoice" as const,
      id: r.id,
      number: r.number,
      date: r.date ?? from,
      netPence: r.netPence,
      vatPence: r.vatPence,
      lines: byInvoice.get(r.id) ?? [],
    })),
    ...creditRows.map((r) => ({
      kind: "credit_note" as const,
      id: r.id,
      number: r.number,
      date: r.date,
      netPence: r.netPence,
      vatPence: r.vatPence,
      lines: byCredit.get(r.id) ?? [],
    })),
  ];
  const expenseInputs: VatExpenseInput[] = expenseRows.map((r) => ({
    id: r.id,
    description: r.description ?? "Expense",
    date: r.date ?? from,
    amountPence: r.amountPence,
    vatPence: r.vatPence,
    taxCode: r.taxCode,
    needsReview: r.needsReview,
  }));

  return { ok: true, periodStart: from, periodEnd: to, ...computeVatReturn({ documents, expenses: expenseInputs }) };
}

function pick(t: typeof invoiceLineItems | typeof creditNoteLineItems) {
  return {
    taxCode: t.taxCode,
    quantity: t.quantity,
    unitPricePence: t.unitPricePence,
    vatRate: t.vatRate,
    discountPercent: t.discountPercent,
    taxCodeNeedsReview: t.taxCodeNeedsReview,
  };
}
