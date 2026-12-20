import "server-only";
import { expenseTax } from "@/lib/expenses/tax";
import { ExpenseVatError, resolveExpenseVat } from "@/lib/expenses/vat-amount";
import { getDb } from "@/db";
import { expenses } from "@/db/schema";
import { refreshExpenseBankSuggestion } from "@/lib/bank/expense-match";
import { withSterlingAmount } from "@/lib/expenses/convert";
import {
  isAllowedExpenseCurrency,
  UNSUPPORTED_CURRENCY_ERROR,
} from "@/lib/expenses/currency";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";
import { appendMileageDescription, mileagePolicyOf, withMileagePolicy } from "@/lib/expenses/mileage";
import { resolveExpenseProject } from "@/lib/expenses/project";
import type { ReviewContext } from "@/lib/expenses/review";
import {
  normalizeExpensePaymentFields,
  type ExpenseParsed,
} from "@/lib/expenses/schema";
import { periodLockError } from "@/lib/period-lock";
import { checkPayerInCompany } from "@/lib/expenses/payer";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import type { ActionResult } from "@/actions/result";
import type { PaymentSource, PaymentSourceVia } from "@/lib/expenses/payment-source";

/**
 * Create an expense from validated input. Shared by the web action, the
 * mobile API and the AI assistant so all apply the same period lock, payer,
 * project and VAT rules. Callers handle authz and the audit entry.
 *
 * `pending` files it for review instead, like an emailed receipt: who paid
 * and how it's recorded are chosen when someone approves it.
 */
export async function createExpenseRecord(
  ctx: ReviewContext,
  input: ExpenseParsed,
  opts: {
    pending?: boolean;
    clientRequestId?: string | null;
    /** How the person said it was paid, for the reviewer, written with the expense. */
    statedPaymentSource?: { source: PaymentSource; via: PaymentSourceVia };
  } = {},
): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  if (input.foreignCurrency && !isAllowedExpenseCurrency(input.foreignCurrency)) {
    return {
      ok: false,
      error: FORM_FIELD_ERROR_SUMMARY,
      fieldErrors: { currency: UNSUPPORTED_CURRENCY_ERROR },
    };
  }
  const converted = await withSterlingAmount(input, { required: true });
  if (!converted.ok) return converted;
  const company = await getOrCreateCompanySettings(companyId);
  const data = withMileagePolicy(converted.data, mileagePolicyOf(company));
  const {
    amountPence,
    resolvedMileageMiles: mileageMiles,
    resolvedMileageRatePence: mileageRatePence,
  } = data;

  let description = data.description;
  if (mileageMiles != null && mileageRatePence != null) {
    description = appendMileageDescription(description, mileageMiles, mileageRatePence);
  }

  const locked = periodLockError(company.booksLockedThrough, data.spentAt);
  if (locked) return { ok: false, error: locked };
  const paidByDefault =
    data.status === "reimbursable"
      ? (data.paidByUserId ?? localUserId)
      : data.paidByUserId;
  const normalized = opts.pending
    ? { ok: true as const, status: "pending" as const, paidByUserId: null }
    : normalizeExpensePaymentFields({
        status: data.status,
        paidByUserId: paidByDefault,
      });
  if (!normalized.ok) {
    return {
      ok: false,
      error: normalized.error,
      fieldErrors: normalized.fieldErrors,
    };
  }

  const payer = await checkPayerInCompany(companyId, normalized.paidByUserId);
  if (!payer.ok) return payer;

  const project = await resolveExpenseProject(companyId, data);
  if (!project.ok) return project;

  // Mileage is outside the scope of VAT; otherwise use the posted code or rate when registered.
  const tax = expenseTax(company, data);
  let vat;
  try {
    vat = resolveExpenseVat({
      amountPence,
      vatRate: tax.vatRate,
      currency: data.foreignCurrency,
      posted: data,
    });
  } catch (e) {
    if (e instanceof ExpenseVatError) return { ok: false, error: e.message, fieldErrors: { vatPounds: e.message } };
    throw e;
  }

  const [row] = await getDb()
    .insert(expenses)
    .values({
      companyId,
      description,
      category: data.category || null,
      spentAt: data.spentAt || null,
      amountPence,
      ...tax,
      ...vat,
      ...(vat.vatPenceSource === "receipt" ? { receiptVatPence: vat.vatPence } : {}),
      status: normalized.status,
      billable: data.billable,
      clientId: project.clientId,
      orderId: project.orderId,
      paidByUserId: normalized.paidByUserId,
      mileageMiles,
      mileageRatePence,
      coversFrom: data.coversFrom ?? null,
      coversTo: data.coversTo ?? null,
      detectedCurrency: data.foreignCurrency,
      originalAmountMinor: data.originalAmountMinor,
      createdByUserId: localUserId,
      submittedByUserId: opts.pending ? localUserId : null,
      clientRequestId: opts.clientRequestId ?? null,
      ...(opts.statedPaymentSource
        ? {
            statedPaymentSource: opts.statedPaymentSource.source,
            statedPaymentSourceVia: opts.statedPaymentSource.via,
          }
        : {}),
    })
    .returning({ id: expenses.id });

  await refreshExpenseBankSuggestion(companyId, row.id);

  return { ok: true, id: row.id };
}
