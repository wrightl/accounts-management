import "server-only";
import { storedLineTax } from "@/lib/documents/schema";
import { isForeignDocumentCurrency } from "@/lib/currency";
import { priceDocument, type DocumentCurrencyColumns } from "@/lib/document-rate";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, invoiceLineItems, invoices } from "@/db/schema";
import { allocateInvoiceNumber } from "@/lib/invoices/allocate";
import { defaultDueDate } from "@/lib/invoices/status";
import type { InvoiceParsed } from "@/lib/invoices/schema";
import { poundsToPence } from "@/lib/money";
import { periodLockError } from "@/lib/period-lock";
import {
  checkRebillExpenses,
  holdRebilledExpenses,
  RebillChangedError,
} from "@/lib/profitability/queries";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import type { ActionResult } from "@/actions/result";

export function buildLineValues(
  lines: InvoiceParsed["lines"],
  company: { vatRegistered: boolean },
) {
  return lines.map((l, i) => {
    const unitPricePence = poundsToPence(l.unitPricePounds);
    return {
      description: l.description,
      quantity: l.quantity,
      unitPricePence,
      ...storedLineTax(company, l),
      discountPercent: l.discountPercent ?? 0,
      position: i,
      expenseId: l.expenseId ?? null,
    };
  });
}

export type InvoiceCurrencyFields = DocumentCurrencyColumns;

/**
 * The currency, rate and both sets of totals for an invoice's lines (see
 * priceDocument). Recharged expenses stay on sterling invoices.
 */
export async function invoiceCurrencyFields(
  data: Pick<InvoiceParsed, "currency" | "fxRate">,
  issueDate: string,
  lineValues: ReturnType<typeof buildLineValues>,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { ok: true; fields: InvoiceCurrencyFields }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }
> {
  if (isForeignDocumentCurrency(data.currency) && lineValues.some((l) => l.expenseId)) {
    // Expenses are recharged at their sterling cost; converting them would
    // bury an exchange difference in the recharge.
    const error = "Recharged expenses can only go on a GBP invoice";
    return { ok: false, error, fieldErrors: { lines: error } };
  }
  return priceDocument(data, issueDate, lineValues, fetchImpl);
}

export function rebilledExpenseIds(lines: Array<{ expenseId: string | null }>): string[] {
  return lines.flatMap((l) => (l.expenseId ? [l.expenseId] : []));
}

/**
 * Create a draft invoice from validated input. Shared by the web action and
 * the AI assistant so both apply the same client, period lock, VAT, rebill
 * and numbering rules. Callers handle authz and the audit entry. Never sends.
 */
export async function createDraftInvoiceRecord(
  ctx: { companyId: string; localUserId: string },
  data: InvoiceParsed,
): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const issueDate = data.issueDate;
  const dueDate = data.dueDate && data.dueDate.length > 0 ? data.dueDate : defaultDueDate(issueDate);

  const db = getDb();
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, data.clientId), eq(clients.companyId, companyId)))
    .limit(1);
  if (!client) return { ok: false, error: "Choose a client" };

  const company = await getOrCreateCompanySettings(companyId);
  const locked = periodLockError(company.booksLockedThrough, issueDate);
  if (locked) return { ok: false, error: locked };
  let lineValues;
  try {
    lineValues = buildLineValues(data.lines, company);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Invalid amount" };
  }
  const priced = await invoiceCurrencyFields(data, issueDate, lineValues);
  if (!priced.ok) return priced;
  const rebillError = await checkRebillExpenses(
    companyId,
    data.clientId,
    rebilledExpenseIds(lineValues),
    null,
  );
  if (rebillError) return { ok: false, error: rebillError };

  const save = () => db.transaction(async (tx) => {
    await holdRebilledExpenses(tx, companyId, rebilledExpenseIds(lineValues));
    const number = await allocateInvoiceNumber(tx, companyId, issueDate);
    const [inv] = await tx
      .insert(invoices)
      .values({
        companyId,
        number,
        clientId: data.clientId,
        status: "draft",
        issueDate,
        dueDate,
        notes: data.notes,
        ...priced.fields,
        createdByUserId: localUserId,
      })
      .returning({ id: invoices.id });

    await tx.insert(invoiceLineItems).values(
      lineValues.map((l) => ({ ...l, invoiceId: inv.id })),
    );
    return inv.id;
  });

  try {
    return { ok: true, id: await save() };
  } catch (e) {
    if (e instanceof RebillChangedError) return { ok: false, error: e.message };
    throw e;
  }
}
