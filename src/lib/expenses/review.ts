import "server-only";
import { expenseTax, keptExpenseTax } from "@/lib/expenses/tax";
import { ExpenseVatError, resolveExpenseVat } from "@/lib/expenses/vat-amount";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { expenseReceipts, expenses } from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { writeAudit } from "@/lib/audit";
import { refreshExpenseBankSuggestion } from "@/lib/bank/expense-match";
import { sterlingFromForeign } from "@/lib/expenses/convert";
import {
  isAllowedExpenseCurrency,
  needsAmountCheck,
  UNSUPPORTED_CURRENCY_ERROR,
} from "@/lib/expenses/currency";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";
import { safeFilename } from "@/lib/files";
import {
  appendMileageDescription,
  fullRateMilesLeft,
  mileagePolicyOf,
  priceMileageClaim,
  vehicleTypeOf,
} from "@/lib/expenses/mileage";
import { listMileageClaimed, lockMileageClaims, mileageOwnerId } from "@/lib/expenses/mileage-claimed";
import { parseReceiptFileAsync } from "@/lib/expenses/receipt-file";
import { receiptSha256 } from "@/lib/expenses/receipt-hash";
import { normalizeExpensePaymentFields } from "@/lib/expenses/schema";
import { checkPayerInCompany } from "@/lib/expenses/payer";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { getStorage } from "@/lib/storage";
import { periodLockError } from "@/lib/period-lock";
import type { ActionResult } from "@/actions/result";

/**
 * Expense review operations shared by web server actions and the mobile API,
 * so both enforce the same rules. Callers handle authz (mutate /
 * requireMobileAuth) and pass the resolved tenant + actor.
 */
export type ReviewContext = { companyId: string; localUserId: string };

export type ApproveStatus = "recorded" | "reimbursable" | "company_paid";

export type ApproveExpenseInput = {
  status: ApproveStatus;
  paidByUserId?: string | null;
  /** Edited fields from the web review form; omitted = keep stored values. */
  fields?: {
    description: string;
    category: string | null;
    spentAt: string | null;
    /** Sterling; 0 for a foreign expense means convert originalAmountMinor. */
    amountPence: number;
    foreignCurrency: string | null;
    originalAmountMinor: number | null;
    /** Posted with the VAT rate; when absent the rate decides the code. */
    taxCode?: string | null;
    vatRate: number;
    /** VAT read from the receipt or typed, with where it came from. */
    vatPounds?: string;
    vatSource?: string;
    billable: boolean;
    clientId: string | null;
    orderId: string | null;
  };
};

export async function approvePendingExpense(
  ctx: ReviewContext,
  id: string,
  input: ApproveExpenseInput,
): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const db = getDb();
  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)))
    .limit(1);
  if (!existing) return { ok: false, error: "Expense not found" };
  if (existing.status !== "pending") {
    return { ok: false, error: "Only pending expenses can be approved" };
  }

  if (
    input.fields?.foreignCurrency &&
    !isAllowedExpenseCurrency(input.fields.foreignCurrency, existing.detectedCurrency)
  ) {
    return {
      ok: false,
      error: FORM_FIELD_ERROR_SUMMARY,
      fieldErrors: { currency: UNSUPPORTED_CURRENCY_ERROR },
    };
  }
  // Approving as stored (the mobile app) can't confirm an ambiguous amount.
  if (!input.fields && needsAmountCheck(existing)) {
    return {
      ok: false,
      error:
        "Check the receipt amount and the GBP amount on the web before approving this expense",
    };
  }

  const foreignCurrency = input.fields
    ? input.fields.foreignCurrency
    : existing.detectedCurrency;
  const originalAmountMinor = input.fields
    ? input.fields.originalAmountMinor
    : existing.originalAmountMinor;
  const spentAt = input.fields ? input.fields.spentAt : existing.spentAt;
  let amountPence = input.fields?.amountPence ?? existing.amountPence;
  if (amountPence <= 0 && foreignCurrency && originalAmountMinor && originalAmountMinor > 0) {
    amountPence =
      (await sterlingFromForeign(foreignCurrency, originalAmountMinor, spentAt)) ?? 0;
    if (amountPence <= 0) {
      const message = `Couldn't get a ${foreignCurrency} exchange rate. Enter the amount in GBP.`;
      return { ok: false, error: message, fieldErrors: { amountPounds: message } };
    }
  }
  if (amountPence <= 0) {
    return {
      ok: false,
      error: "Enter a positive amount before approving",
      fieldErrors: { amountPounds: "Enter a positive amount before approving" },
    };
  }

  const paidByDefault =
    input.status === "reimbursable"
      ? (input.paidByUserId ?? existing.submittedByUserId ?? localUserId)
      : (input.paidByUserId ?? null);
  const normalized = normalizeExpensePaymentFields({
    status: input.status,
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

  const company = await getOrCreateCompanySettings(companyId);
  // Approving brings the expense into the books on its spend date.
  const locked = periodLockError(company.booksLockedThrough, spentAt);
  if (locked) return { ok: false, error: locked };
  const tax = input.fields
    ? expenseTax(company, { taxCode: input.fields.taxCode, vatRate: input.fields.vatRate })
    : keptExpenseTax(company, existing);
  let vat;
  try {
    vat = resolveExpenseVat({
      amountPence,
      vatRate: tax.vatRate,
      currency: input.fields ? input.fields.foreignCurrency : existing.detectedCurrency,
      posted: input.fields,
      // A pending expense's VAT hasn't been chosen yet, so its receipt figure is offered.
      receiptVatPence: existing.receiptVatPence,
    });
  } catch (e) {
    if (e instanceof ExpenseVatError) return { ok: false, error: e.message, fieldErrors: { vatPounds: e.message } };
    throw e;
  }

  const save = (
    writer: Pick<typeof db, "update">,
    mileage?: Pick<
      typeof expenses.$inferInsert,
      "amountPence" | "description" | "mileageRatePence" | "lowerRateMiles" | "lowerRatePence"
    >,
  ) => writer
    .update(expenses)
    .set({
      ...(input.fields
        ? {
            description: input.fields.description,
            category: input.fields.category || null,
            spentAt: input.fields.spentAt || null,
            billable: input.fields.billable,
            clientId: input.fields.clientId,
            orderId: input.fields.orderId,
            mileageMiles: null,
            mileageRatePence: null,
            vehicleType: null,
            lowerRateMiles: null,
            lowerRatePence: null,
            detectedCurrency: input.fields.foreignCurrency,
            originalAmountMinor: input.fields.originalAmountMinor,
          }
        : {}),
      amountPence,
      ...tax,
      ...vat,
      ...(vat.vatPenceSource === "receipt" ? { receiptVatPence: vat.vatPence } : {}),
      status: normalized.status,
      paidByUserId: normalized.paidByUserId,
      ...mileage,
    })
    .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)));

  const miles = existing.mileageMiles;
  if (!input.fields && miles != null) {
    // A pending claim doesn't count towards anyone's 10,000 miles until now,
    // and approving can change whose it is, so it is priced again here.
    const ownerId = await mileageOwnerId(companyId);
    const driverId = normalized.paidByUserId ?? ownerId ?? existing.createdByUserId;
    await db.transaction(async (tx) => {
      await lockMileageClaims(tx, companyId);
      const claimed = await listMileageClaimed(companyId, ownerId, { excludeExpenseId: id, db: tx });
      const price = priceMileageClaim(mileagePolicyOf(company), {
        date: spentAt,
        miles,
        postedRatePence: existing.mileageRatePence,
        vehicle: vehicleTypeOf(existing.vehicleType),
        fullRateMilesLeft: fullRateMilesLeft(claimed, driverId, spentAt),
      });
      await save(tx, {
        amountPence: price.amountPence,
        description: appendMileageDescription(existing.description, miles, price),
        mileageRatePence: price.ratePence,
        lowerRateMiles: price.lowerRateMiles,
        lowerRatePence: price.lowerRatePence,
      });
    });
  } else {
    await save(db);
  }

  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: "expense.approve",
    entityType: "expense",
    entityId: id,
    meta: { status: normalized.status },
  });

  await refreshExpenseBankSuggestion(companyId, id);

  return { ok: true, id };
}

/** Reject = discard: delete a pending expense and its receipt files. */
export async function rejectPendingExpense(
  ctx: ReviewContext,
  id: string,
): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const db = getDb();
  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)))
    .limit(1);
  if (!existing) return { ok: false, error: "Expense not found" };
  if (existing.status !== "pending") {
    return { ok: false, error: "Only pending expenses can be rejected" };
  }

  const receipts = await db
    .select()
    .from(expenseReceipts)
    .where(
      and(
        eq(expenseReceipts.expenseId, id),
        rowOfCompany(expenseReceipts.expenseId, expenses, companyId),
      ),
    );
  const storage = getStorage();
  for (const r of receipts) {
    try {
      await storage.delete(r.blobPath);
    } catch {
      /* ignore missing blob */
    }
  }

  await db
    .delete(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)));

  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: "expense.reject",
    entityType: "expense",
    entityId: id,
  });

  return { ok: true, id };
}

/** Validate (size, sniffed type) and store a receipt against an expense. */
export async function storeExpenseReceipt(
  ctx: ReviewContext,
  expenseId: string,
  formData: FormData,
  fieldName = "receipt",
): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const db = getDb();
  const [expense] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.companyId, companyId)))
    .limit(1);
  if (!expense) return { ok: false, error: "Expense not found" };

  const parsed = await parseReceiptFileAsync(formData, fieldName);
  if (!parsed.ok) return parsed;
  const { file, bytes, contentType } = parsed.data;

  const stored = await getStorage().put(
    `receipts/${expenseId}/${Date.now()}-${safeFilename(file.name)}`,
    bytes,
    contentType,
  );

  const [row] = await db
    .insert(expenseReceipts)
    .values({
      expenseId,
      blobPath: stored.path,
      filename: safeFilename(file.name),
      contentType,
      sizeBytes: stored.size,
      contentSha256: receiptSha256(bytes),
    })
    .returning({ id: expenseReceipts.id });

  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: "expense.receipt_upload",
    entityType: "expense_receipt",
    entityId: row.id,
    meta: { expenseId, filename: file.name },
  });

  return { ok: true, id: row.id };
}
