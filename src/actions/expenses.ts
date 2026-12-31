"use server";

import { revalidatePath } from "next/cache";
import { capturedExpenseTax, expenseTax } from "@/lib/expenses/tax";
import { ExpenseVatError, resolveExpenseVat } from "@/lib/expenses/vat-amount";
import { and, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { expenseReceipts, expenses, reimbursementItems, reimbursements } from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { writeAudit } from "@/lib/audit";
import { mutate, mutateWide } from "@/lib/mutate";
import { getStorage } from "@/lib/storage";
import {
  appendMileageDescription,
  fullRateMilesLeft,
  mileagePolicyOf,
  mileageTaxYear,
  priceMileageClaim,
  vehicleError,
  vehicleTypeOf,
  withMileagePolicy,
  type MileagePrice,
  type VehicleType,
} from "@/lib/expenses/mileage";
import {
  expenseImportHasErrors,
  parseExpenseImportCsv,
  type ParsedExpenseImportRow,
} from "@/lib/expenses/import-csv";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { MILEAGE_CATEGORY } from "@/lib/expenses/categories";
import { listMileageClaimed, lockMileageClaims, mileageOwnerId } from "@/lib/expenses/mileage-claimed";
import { withSterlingAmount } from "@/lib/expenses/convert";
import {
  isAllowedExpenseCurrency,
  UNSUPPORTED_CURRENCY_ERROR,
} from "@/lib/expenses/currency";
import { disallowClaims, restoreClaim } from "@/lib/expenses/disallow";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";
import { getEmailExpensesFingerprint, listFounders } from "@/lib/expenses/queries";
import { requireActionPermission } from "@/lib/auth";
import {
  coverDatesError,
  expenseCoverDatesSchema,
  expenseRawFromFormData,
  normalizeExpensePaymentFields,
  parseExpenseImportCsvFile,
  parseExpenseInput,
} from "@/lib/expenses/schema";
import { parseVatRate } from "@/lib/vat";
import type { ActionResult } from "@/actions/result";
import { periodLockError } from "@/lib/period-lock";
import { checkPeriodOpen, getBooksLockedThrough } from "@/lib/period-lock-queries";
import { refreshExpenseBankSuggestion } from "@/lib/bank/expense-match";
import { resolveFxRate } from "@/lib/bank/fx";
import {
  bankDebitLinkError,
  ExpenseLinkError,
  isExpenseLinkedToBank,
  LINKED_EXPENSE_DELETE_ERROR,
  LINKED_EXPENSE_EDIT_ERROR,
  linkExpenseToBankTx,
} from "@/lib/bank/expense-link";
import { homeClaimDate } from "@/lib/expenses/home";
import { homeClaimTaken, homeColumns } from "@/lib/expenses/home-claim";
import { resolveExpenseProject } from "@/lib/expenses/project";
import { getExpenseRebill } from "@/lib/profitability/queries";
import { createExpenseRecord } from "@/lib/expenses/create";
import {
  readReceiptFields,
  type ReceiptExtractionResult,
} from "@/lib/expenses/receipt-extract";
import {
  approvePendingExpense,
  rejectPendingExpense,
  storeExpenseReceipt,
} from "@/lib/expenses/review";

const JUST_CHANGED_ERROR = "This expense has just been changed. Reload the page and try again.";
const SETTLED_CLAIM_ERROR =
  "This claim is included in your opening balances, so it can't be changed. An admin or accountant can put it back to reimbursable first.";
const DISALLOWED_CLAIM_ERROR =
  "This claim is marked as not allowed, so it can't be changed. An admin can restore it first.";
const CLAIM_PATHS = ["/expenses", "/reimbursements", "/directors-loans", "/dashboard", "/transactions"];

export type ExpenseImportPreviewResult =
  | { ok: true; rows: ParsedExpenseImportRow[] }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

export type CreateExpenseResult = ActionResult & {
  /** Set when the expense saved but its bank transaction couldn't be linked. */
  bankLinkError?: string;
};

export async function createExpense(formData: FormData): Promise<CreateExpenseResult> {
  const parsed = parseExpenseInput(expenseRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const rawTxId = formData.get("bankTransactionId");
  const bankTransactionId = typeof rawTxId === "string" && rawTxId ? rawTxId : null;
  if (bankTransactionId) {
    if (parsed.data.useMileage) {
      return { ok: false, error: "A mileage claim can't be created from a bank transaction" };
    }
    if (parsed.data.homeClaim) {
      return {
        ok: false,
        error: "The use of home flat rate can't be claimed from a bank transaction. Enter the amount paid instead.",
      };
    }
    if (parsed.data.status === "reimbursable") {
      const message = "A bank payment was made by the company, so it can't be reimbursable";
      return { ok: false, error: message, fieldErrors: { status: message } };
    }
  }

  return mutateWide<CreateExpenseResult>(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      if (bankTransactionId) {
        // Check first so a stale link doesn't leave an extra expense behind.
        const linkError = await bankDebitLinkError(companyId, bankTransactionId);
        if (linkError) return { ok: false, error: linkError };
      }
      const created = await createExpenseRecord({ companyId, localUserId }, parsed.data);
      if (!created.ok || !bankTransactionId || !created.id) return created;
      try {
        const { matchId } = await linkExpenseToBankTx(companyId, {
          expenseId: created.id,
          bankTransactionId,
        });
        await writeAudit({
          companyId,
          actorUserId: localUserId,
          action: "bank.link_expense",
          entityType: "reconciliation_match",
          entityId: matchId,
          meta: { expenseId: created.id, bankTransactionId },
        });
      } catch (e) {
        // Lost a race with another link; the expense stands and can be linked later.
        if (!(e instanceof ExpenseLinkError)) throw e;
        return { ...created, bankLinkError: e.message };
      }
      return created;
    },
    {
      audit: {
        action: "expense.create",
        entityType: "expense",
        meta: bankTransactionId ? { bankTransactionId } : undefined,
      },
      paths: ["/expenses", "/reimbursements", "/dashboard", "/transactions"],
    },
  );
}

export async function updateExpense(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  // Allow zero until we know whether this is a pending draft (checked inside mutate).
  const input = parseExpenseInput(expenseRawFromFormData(formData), {
    allowZeroAmount: true,
  });
  if (!input.ok) {
    return {
      ok: false,
      error: input.error,
      fieldErrors: input.fieldErrors,
    };
  }

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const db = getDb();
      const [existing] = await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Expense not found" };
      if (existing.status === "reimbursed") {
        return { ok: false, error: "Cannot edit a reimbursed expense" };
      }
      if (existing.status === "disallowed") return { ok: false, error: DISALLOWED_CLAIM_ERROR };
      if (existing.status === "in_opening_balance") return { ok: false, error: SETTLED_CLAIM_ERROR };

      const currency = input.data.foreignCurrency;
      if (currency && !isAllowedExpenseCurrency(currency, existing.detectedCurrency)) {
        return {
          ok: false,
          error: FORM_FIELD_ERROR_SUMMARY,
          fieldErrors: { currency: UNSUPPORTED_CURRENCY_ERROR },
        };
      }
      if (input.data.homeClaim) {
        if (existing.status === "pending") {
          return { ok: false, error: "Approve this expense before claiming the use of home flat rate on it" };
        }
        input.data.spentAt ||= homeClaimDate(input.data.homeClaim.month);
      }
      const sterling = await withSterlingAmount(input.data, {
        required: existing.status !== "pending",
      });
      if (!sterling.ok) return sterling;
      const company = await getOrCreateCompanySettings(companyId);
      const mileagePolicy = mileagePolicyOf(company);
      if (sterling.data.useMileage) {
        const error = vehicleError(mileagePolicy, vehicleTypeOf(sterling.data.vehicleType));
        if (error) return { ok: false, error: FORM_FIELD_ERROR_SUMMARY, fieldErrors: { vehicleType: error } };
      }
      const ownerId = sterling.data.useMileage ? await mileageOwnerId(companyId) : null;
      const driverOf = (paidByUserId: string | null) =>
        paidByUserId ?? ownerId ?? existing.createdByUserId;
      const driverId = driverOf(
        sterling.data.status === "company_paid" ? null : sterling.data.paidByUserId,
      );
      /** The claim priced against everyone else's miles, as they stand when this is called. */
      const priceMileage = async (reader: Pick<typeof db, "select">) =>
        withMileagePolicy(
          sterling.data,
          mileagePolicy,
          sterling.data.useMileage
            ? fullRateMilesLeft(
                await listMileageClaimed(companyId, ownerId, { excludeExpenseId: id, db: reader }),
                driverId,
                sterling.data.spentAt,
              )
            : 0,
          {
            date: existing.spentAt,
            miles: existing.mileageMiles,
            ratePence: existing.mileageRatePence,
            vehicle: vehicleTypeOf(existing.vehicleType),
            lowerRateMiles: existing.lowerRateMiles,
            lowerRatePence: existing.lowerRatePence,
            sameDriver: driverOf(existing.paidByUserId) === driverId,
          },
        );
      const parsed = { ...sterling, data: await priceMileage(db) };

      if (
        existing.status !== "pending" &&
        parsed.data.amountPence <= 0
      ) {
        return {
          ok: false,
          error: "Amount must be positive",
          fieldErrors: { amountPounds: "Amount must be positive" },
        };
      }

      const amountPence = parsed.data.amountPence;
      const mileageMiles = parsed.data.useMileage
        ? parsed.data.resolvedMileageMiles
        : null;
      const mileageRatePence = parsed.data.useMileage
        ? parsed.data.resolvedMileageRatePence
        : null;

      let description = parsed.data.description;
      if (mileageMiles != null && mileageRatePence != null) {
        description = appendMileageDescription(description, mileageMiles, {
          ratePence: mileageRatePence,
          lowerRateMiles: parsed.data.lowerRateMiles,
          lowerRatePence: parsed.data.lowerRatePence,
        });
      }

      // Pending expenses stay pending until explicitly approved.
      const status: "pending" | "recorded" | "reimbursable" | "company_paid" =
        existing.status === "pending"
          ? "pending"
          : parsed.data.status === "reimbursable" ||
              parsed.data.status === "recorded" ||
              parsed.data.status === "company_paid"
            ? parsed.data.status
            : existing.status;

      // A bank-linked expense must keep agreeing with the payment that settled it.
      if (
        (existing.amountPence !== amountPence ||
          existing.spentAt !== (parsed.data.spentAt || null) ||
          existing.status !== status) &&
        (await isExpenseLinkedToBank(companyId, id))
      ) {
        return { ok: false, error: LINKED_EXPENSE_EDIT_ERROR };
      }

      const normalized = normalizeExpensePaymentFields({
        status: status === "pending" ? "recorded" : status,
        paidByUserId: parsed.data.paidByUserId,
      });
      if (existing.status !== "pending" && !normalized.ok) {
        return {
          ok: false,
          error: normalized.error,
          fieldErrors: normalized.fieldErrors,
        };
      }

      // Pending submissions aren't in the books yet, so they stay editable.
      if (existing.status !== "pending") {
        const locked = periodLockError(
          company.booksLockedThrough,
          existing.spentAt,
          parsed.data.spentAt || null,
        );
        if (locked) return { ok: false, error: locked };
      }
      const tax = expenseTax(company, parsed.data);
      let vat;
      try {
        vat = resolveExpenseVat({
          amountPence,
          vatRate: tax.vatRate,
          currency: parsed.data.foreignCurrency,
          posted: parsed.data,
          receiptVatPence: existing.receiptVatPence,
          existing,
        });
      } catch (e) {
        if (e instanceof ExpenseVatError) {
          return { ok: false, error: e.message, fieldErrors: { vatPounds: e.message } };
        }
        throw e;
      }
      const vatPence = vat.vatPence;

      const home = await homeColumns(
        { companyId, entityType: company.entityType },
        parsed.data.homeClaim,
        {
          paidByUserId: normalized.ok ? normalized.paidByUserId : null,
          postedWorkerId: parsed.data.homeWorkerId,
          fallbackId: existing.createdByUserId,
        },
        existing,
      );
      if (!home.ok) return home;

      const project = await resolveExpenseProject(companyId, parsed.data);
      if (!project.ok) return project;
      const rebill = await getExpenseRebill(companyId, id);
      if (
        rebill &&
        (!parsed.data.billable ||
          project.clientId !== existing.clientId ||
          amountPence !== existing.amountPence ||
          vatPence !== existing.vatPence)
      ) {
        return {
          ok: false,
          error: `This expense is recharged on invoice ${rebill.number}. Remove it from that invoice before changing the amount, client or rebillable setting.`,
        };
      }

      const save = (writer: Pick<typeof db, "update">) => writer
        .update(expenses)
        .set({
          description,
          category: parsed.data.category || null,
          spentAt: parsed.data.spentAt || null,
          amountPence,
          ...tax,
          ...vat,
          ...(vat.vatPenceSource === "receipt" ? { receiptVatPence: vat.vatPence } : {}),
          status,
          billable: parsed.data.billable,
          clientId: project.clientId,
          orderId: project.orderId,
          paidByUserId:
            existing.status === "pending"
              ? existing.paidByUserId
              : normalized.ok
                ? normalized.paidByUserId
                : existing.paidByUserId,
          mileageMiles,
          mileageRatePence,
          vehicleType: parsed.data.mileageVehicle,
          lowerRateMiles: parsed.data.lowerRateMiles,
          lowerRatePence: parsed.data.lowerRatePence,
          ...home.columns,
          // Left as they are when the caller didn't send them.
          ...(parsed.data.coversFrom !== undefined ? { coversFrom: parsed.data.coversFrom } : {}),
          ...(parsed.data.coversTo !== undefined ? { coversTo: parsed.data.coversTo } : {}),
          detectedCurrency: parsed.data.foreignCurrency,
          originalAmountMinor: parsed.data.originalAmountMinor,
        })
        // Paid back or marked as not allowed since it was read, it must stay as it now is.
        .where(
          and(
            eq(expenses.id, id),
            eq(expenses.companyId, companyId),
            eq(expenses.status, existing.status),
          ),
        )
        .returning({ id: expenses.id });
      let saved: { id: string }[] = [];
      if (parsed.data.useMileage) {
        // Another claim may have used the full rate miles since this one was priced.
        const stillRight = await db.transaction(async (tx) => {
          await lockMileageClaims(tx, companyId);
          const now = await priceMileage(tx);
          if (now.amountPence !== amountPence || now.lowerRateMiles !== parsed.data.lowerRateMiles) return false;
          saved = await save(tx);
          return true;
        });
        if (!stillRight) {
          return { ok: false, error: "Another mileage claim was saved at the same time. Save this one again." };
        }
      } else {
        try {
          saved = await save(db);
        } catch (e) {
          const taken = homeClaimTaken(e);
          if (taken) return taken;
          throw e;
        }
      }

      if (saved.length === 0) {
        return { ok: false, error: JUST_CHANGED_ERROR };
      }

      const matchFieldsChanged =
        existing.detectedCurrency !== parsed.data.foreignCurrency ||
        existing.originalAmountMinor !== parsed.data.originalAmountMinor ||
        existing.amountPence !== amountPence ||
        existing.spentAt !== (parsed.data.spentAt || null) ||
        existing.description !== description ||
        existing.status !== status;

      if (matchFieldsChanged || status === "reimbursable") {
        await refreshExpenseBankSuggestion(companyId, id);
      }

      return { ok: true, id };
    },
    {
      audit: { action: "expense.update", entityType: "expense", entityId: id },
      paths: ["/expenses", `/expenses/${id}`, "/reimbursements", "/dashboard", "/transactions"],
    },
  );
}

/**
 * Change only the period an expense covers. Unlike a full edit this is allowed
 * on a locked period and on a reimbursed expense: the dates move no money and
 * change no figure already reported, they only tell the accountant which
 * periods the cost belongs to. The audit entry records the dates before and after.
 */
export async function updateExpenseCoverDates(
  id: string,
  input: { coversFrom: string; coversTo: string },
): Promise<ActionResult> {
  const parsed = expenseCoverDatesSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: FORM_FIELD_ERROR_SUMMARY,
      fieldErrors: { coversTo: "Enter a valid date" },
    };
  }
  const coversFrom = parsed.data.coversFrom ?? null;
  const coversTo = parsed.data.coversTo ?? null;
  const invalid = coverDatesError(coversFrom, coversTo);
  if (invalid) return { ok: false, error: FORM_FIELD_ERROR_SUMMARY, fieldErrors: invalid };

  // Filled in once the expense is read; the audit entry is written after the change.
  const meta: Record<string, unknown> = { coversFrom, coversTo };
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const db = getDb();
      const [existing] = await db
        .select({
          coversFrom: expenses.coversFrom,
          coversTo: expenses.coversTo,
          status: expenses.status,
        })
        .from(expenses)
        .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Expense not found" };
      if (existing.status === "disallowed") return { ok: false, error: DISALLOWED_CLAIM_ERROR };
      meta.previousCoversFrom = existing.coversFrom;
      meta.previousCoversTo = existing.coversTo;
      const updated = await db
        .update(expenses)
        .set({ coversFrom, coversTo })
        .where(
          and(
            eq(expenses.id, id),
            eq(expenses.companyId, companyId),
            ne(expenses.status, "disallowed"),
          ),
        )
        .returning({ id: expenses.id });
      if (updated.length === 0) return { ok: false, error: JUST_CHANGED_ERROR };
      return { ok: true, id };
    },
    {
      audit: { action: "expense.cover_dates", entityType: "expense", entityId: id, meta },
      paths: ["/expenses", `/expenses/${id}`],
    },
  );
}

export async function approveExpense(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseExpenseInput(expenseRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  if (parsed.data.useMileage) {
    return {
      ok: false,
      error: "Mileage expenses cannot be approved from email submissions",
    };
  }
  if (parsed.data.homeClaim) {
    return { ok: false, error: "Approve this expense before claiming the use of home flat rate on it" };
  }

  const targetStatus = parsed.data.status;
  if (
    targetStatus !== "recorded" &&
    targetStatus !== "reimbursable" &&
    targetStatus !== "company_paid"
  ) {
    return {
      ok: false,
      error: "Select a status to approve into",
      fieldErrors: { status: "Select a status to approve into" },
    };
  }

  return mutate(
    "accounts:write",
    async (ctx) => {
      const project = await resolveExpenseProject(ctx.companyId, parsed.data);
      if (!project.ok) return project;
      return approvePendingExpense(ctx, id, {
        status: targetStatus,
        paidByUserId: parsed.data.paidByUserId,
        fields: {
          description: parsed.data.description,
          category: parsed.data.category || null,
          spentAt: parsed.data.spentAt || null,
          amountPence: parsed.data.amountPence,
          foreignCurrency: parsed.data.foreignCurrency,
          originalAmountMinor: parsed.data.originalAmountMinor,
          taxCode: parsed.data.taxCode,
          vatRate: parseVatRate(parsed.data.vatRate),
          vatPounds: parsed.data.vatPounds,
          vatSource: parsed.data.vatSource,
          billable: parsed.data.billable,
          clientId: project.clientId,
          orderId: project.orderId,
        },
      });
    },
    { paths: ["/expenses", `/expenses/${id}`, "/reimbursements", "/dashboard", "/transactions"] },
  );
}

export async function rejectExpense(id: string): Promise<ActionResult> {
  return mutate("accounts:write", (ctx) => rejectPendingExpense(ctx, id), {
    paths: ["/expenses", "/dashboard"],
  });
}

export async function deleteExpense(id: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const db = getDb();
      const [existing] = await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, id), eq(expenses.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Expense not found" };
      if (existing.status === "reimbursed") {
        return { ok: false, error: "Cannot delete a reimbursed expense" };
      }
      if (existing.status === "disallowed") return { ok: false, error: DISALLOWED_CLAIM_ERROR };
      if (existing.status === "in_opening_balance") return { ok: false, error: SETTLED_CLAIM_ERROR };
      const rebill = await getExpenseRebill(companyId, id);
      if (rebill) {
        return {
          ok: false,
          error: `This expense is recharged on invoice ${rebill.number}. Remove it from that invoice first.`,
        };
      }
      if (await isExpenseLinkedToBank(companyId, id)) {
        return { ok: false, error: LINKED_EXPENSE_DELETE_ERROR };
      }
      if (existing.status !== "pending") {
        const locked = await checkPeriodOpen(companyId, existing.spentAt);
        if (locked) return { ok: false, error: locked };
      }

      const linked = await db
        .select({ id: reimbursementItems.id })
        .from(reimbursementItems)
        .where(
          and(
            eq(reimbursementItems.expenseId, id),
            rowOfCompany(reimbursementItems.reimbursementId, reimbursements, companyId),
          ),
        )
        .limit(1);
      if (linked[0]) {
        return { ok: false, error: "Expense is part of a reimbursement run" };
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
      // Only while it is still as it was checked, and before its files go: a claim settled or
      // marked as not allowed a moment ago must keep both.
      const deleted = await db
        .delete(expenses)
        .where(
          and(
            eq(expenses.id, id),
            eq(expenses.companyId, companyId),
            eq(expenses.status, existing.status),
          ),
        )
        .returning({ id: expenses.id });
      if (deleted.length === 0) return { ok: false, error: JUST_CHANGED_ERROR };

      const storage = getStorage();
      for (const r of receipts) {
        try {
          await storage.delete(r.blobPath);
        } catch {
          /* ignore missing blob */
        }
      }
      return { ok: true };
    },
    {
      audit: { action: "expense.delete", entityType: "expense", entityId: id },
      paths: ["/expenses", "/dashboard"],
    },
  );
}

/** Mark expenses people paid for personally as claims that aren't allowed (admins). */
export async function disallowExpenses(input: {
  expenseIds: string[];
  reason: string;
}): Promise<ActionResult> {
  return mutate("claims:correct", (ctx) => disallowClaims(ctx, input), {
    paths: CLAIM_PATHS,
  });
}

/** Undo {@link disallowExpenses} for one expense (admins). */
export async function restoreExpense(id: string): Promise<ActionResult> {
  return mutate("claims:correct", (ctx) => restoreClaim(ctx, id), {
    paths: CLAIM_PATHS,
  });
}

export async function uploadReceipt(
  expenseId: string,
  formData: FormData,
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    (ctx) => storeExpenseReceipt(ctx, expenseId, formData),
    { paths: [`/expenses/${expenseId}`] },
  );
}

export async function extractReceiptFields(
  formData: FormData,
): Promise<ReceiptExtractionResult> {
  return mutateWide("accounts:write", ({ companyId }) => readReceiptFields(formData, companyId));
}

export async function deleteReceipt(receiptId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const db = getDb();
      const [row] = await db
        .select({ receipt: expenseReceipts, expenseStatus: expenses.status })
        .from(expenseReceipts)
        .innerJoin(expenses, eq(expenseReceipts.expenseId, expenses.id))
        .where(and(eq(expenseReceipts.id, receiptId), eq(expenses.companyId, companyId)))
        .limit(1);
      if (!row) return { ok: false, error: "Receipt not found" };
      if (row.expenseStatus === "disallowed") return { ok: false, error: DISALLOWED_CLAIM_ERROR };
      const { receipt } = row;

      const deleted = await db
        .delete(expenseReceipts)
        .where(
          and(
            eq(expenseReceipts.id, receipt.id),
            rowOfCompany(expenseReceipts.expenseId, expenses, companyId),
            inArray(
              expenseReceipts.expenseId,
              db
                .select({ id: expenses.id })
                .from(expenses)
                .where(and(eq(expenses.companyId, companyId), ne(expenses.status, "disallowed"))),
            ),
          ),
        )
        .returning({ id: expenseReceipts.id });
      if (deleted.length === 0) return { ok: false, error: JUST_CHANGED_ERROR };
      try {
        await getStorage().delete(receipt.blobPath);
      } catch {
        /* ignore */
      }

      revalidatePath(`/expenses/${receipt.expenseId}`);
      return { ok: true };
    },
    {
      audit: {
        action: "expense.receipt_delete",
        entityType: "expense_receipt",
        entityId: receiptId,
      },
    },
  );
}

export async function previewExpenseImport(
  formData: FormData,
): Promise<ExpenseImportPreviewResult> {
  const fileParsed = parseExpenseImportCsvFile(formData);
  if (!fileParsed.ok) {
    return {
      ok: false,
      error: fileParsed.error,
      fieldErrors: fileParsed.fieldErrors,
    };
  }

  return mutateWide("accounts:write", async ({ companyId, localUserId }) => {
    const ownerId = await mileageOwnerId(companyId);
    const [founders, settings, claimed] = await Promise.all([
      listFounders(companyId),
      getOrCreateCompanySettings(companyId),
      listMileageClaimed(companyId, ownerId),
    ]);
    const text = await fileParsed.data.file.text();
    const rows = parseExpenseImportCsv(
      text,
      founders,
      mileagePolicyOf(settings),
      { claimed, defaultDriverId: ownerId ?? localUserId },
    );
    if (rows.length === 0) {
      return {
        ok: false,
        error: "No data rows found in CSV",
        fieldErrors: { csv: "No data rows found in CSV" },
      };
    }
    return { ok: true, rows };
  });
}

export async function commitExpenseImport(
  rowsJson: string,
): Promise<ActionResult & { count?: number }> {
  let rows: ParsedExpenseImportRow[];
  try {
    rows = JSON.parse(rowsJson) as ParsedExpenseImportRow[];
  } catch {
    return {
      ok: false,
      error: "Invalid import payload",
      fieldErrors: { commit: "Invalid import payload" },
    };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      ok: false,
      error: "No rows to import",
      fieldErrors: { commit: "No rows to import" },
    };
  }
  if (expenseImportHasErrors(rows)) {
    return {
      ok: false,
      error: "Fix validation errors before importing",
      fieldErrors: { commit: "Fix validation errors before importing" },
    };
  }

  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const lockedThrough = await getBooksLockedThrough(companyId);
      for (const row of rows) {
        const locked = periodLockError(lockedThrough, row.spentAt);
        if (locked) {
          const error = `Row ${row.rowNumber}: ${locked}`;
          return { ok: false, error, fieldErrors: { commit: error } };
        }
      }
      const db = getDb();
      const insertedIds: string[] = [];
      const company = await getOrCreateCompanySettings(companyId);
      const mileagePolicy = mileagePolicyOf(company);
      const ownerId = await mileageOwnerId(companyId);
      for (const row of rows) {
        if (!row.mileageMiles) continue;
        const problem = vehicleError(mileagePolicy, vehicleTypeOf(row.vehicleType));
        if (problem) {
          const error = `Row ${row.rowNumber}: ${problem}`;
          return { ok: false, error, fieldErrors: { commit: error } };
        }
      }
      await db.transaction(async (tx) => {
        await lockMileageClaims(tx, companyId);
        const claimed = await listMileageClaimed(companyId, ownerId, { db: tx });
        for (const row of rows) {
          // The rows come back from the browser, so the mileage rates and
          // amount are worked out again here rather than trusted.
          let mileage: (MileagePrice & { description: string; vehicleType: VehicleType }) | null = null;
          if (row.mileageMiles != null && row.mileageMiles > 0) {
            const vehicle = vehicleTypeOf(row.vehicleType);
            const driverId =
              (row.status === "company_paid" ? null : row.paidByUserId) ?? ownerId ?? localUserId;
            const price = priceMileageClaim(mileagePolicy, {
              date: row.spentAt,
              miles: row.mileageMiles,
              postedRatePence: row.mileageRatePence,
              vehicle,
              fullRateMilesLeft: fullRateMilesLeft(claimed, driverId, row.spentAt),
            });
            if (vehicle === "car_or_van") {
              claimed.push({
                driverId,
                taxYear: mileageTaxYear(row.spentAt),
                miles: row.mileageMiles - (price.lowerRateMiles ?? 0),
              });
            }
            mileage = {
              ...price,
              vehicleType: vehicle,
              description: appendMileageDescription(row.description, row.mileageMiles, price),
            };
          }
          const [created] = await tx
            .insert(expenses)
            .values({
              companyId,
              description: mileage?.description ?? row.description,
              category: mileage ? MILEAGE_CATEGORY : row.category,
              spentAt: row.spentAt,
              amountPence: mileage?.amountPence ?? row.amountPence,
              ...capturedExpenseTax(company),
              vatPence: 0,
              status: row.status,
              billable: false,
              paidByUserId: row.status === "company_paid" ? null : row.paidByUserId,
              mileageMiles: mileage ? row.mileageMiles : null,
              mileageRatePence: mileage?.ratePence ?? null,
              vehicleType: mileage?.vehicleType ?? null,
              lowerRateMiles: mileage?.lowerRateMiles ?? null,
              lowerRatePence: mileage?.lowerRatePence ?? null,
              createdByUserId: localUserId,
            })
            .returning({ id: expenses.id });
          insertedIds.push(created.id);
        }
      });

      for (const id of insertedIds) {
        await refreshExpenseBankSuggestion(companyId, id);
      }

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "expense.import",
        entityType: "expense",
        entityId: localUserId,
        meta: { count: rows.length },
      });

      return { ok: true, count: rows.length };
    },
    { paths: ["/expenses", "/reimbursements", "/dashboard", "/transactions"] },
  );
}

/** Change marker the expenses list polls to pick up new email submissions. */
export async function fetchEmailExpensesFingerprint(): Promise<
  { ok: true; fingerprint: string } | { ok: false; error: string }
> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding first." };
  }
  return {
    ok: true,
    fingerprint: await getEmailExpensesFingerprint(authz.user.companyId),
  };
}

/** Bank of England rate (foreign units per £1) the expense form converts with. */
export async function fetchExpenseExchangeRate(
  currency: string,
  onDate: string,
): Promise<
  { ok: true; foreignPerGbp: number; observationDate: string } | { ok: false; error: string }
> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(onDate)
    ? onDate
    : new Date().toISOString().slice(0, 10);
  const rate = await resolveFxRate(currency, date).catch(() => null);
  if (!rate) return { ok: false, error: `No ${currency} exchange rate available` };
  return { ok: true, foreignPerGbp: rate.foreignPerGbp, observationDate: rate.observationDate };
}
