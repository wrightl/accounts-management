"use server";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  invoiceLineItems,
  invoices,
} from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { writeAudit } from "@/lib/audit";
import { mutate } from "@/lib/mutate";
import {
  canEditInvoice,
  canTransition,
  defaultDueDate,
  storedStatus,
  type InvoiceStatus,
} from "@/lib/invoices/status";
import { getInvoiceDetail } from "@/lib/invoices/queries";
import {
  buildLineValues,
  createDraftInvoiceRecord,
  invoiceCurrencyFields,
  rebilledExpenseIds,
} from "@/lib/invoices/create";
import {
  invoiceRawFromFormData,
  parseInvoiceInput,
} from "@/lib/invoices/schema";
import { enqueueSendJob, processSendJob } from "@/lib/outbox";
import { creditAdjustmentForInvoice } from "@/lib/credit-notes/adjustments";
import { periodLockError } from "@/lib/period-lock";
import { checkPeriodOpen } from "@/lib/period-lock-queries";
import { getCompanySettings, getOrCreateCompanySettings } from "@/lib/settings/queries";
import { onlinePaymentsStatus } from "@/lib/payments/online-status";
import {
  checkRebillExpenses,
  holdRebilledExpenses,
  RebillChangedError,
} from "@/lib/profitability/queries";
import type { ActionResult } from "@/actions/result";

export async function createInvoice(formData: FormData): Promise<ActionResult> {
  const parsed = parseInvoiceInput(invoiceRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return mutate(
    "accounts:write",
    (ctx) => createDraftInvoiceRecord(ctx, parsed.data),
    {
      audit: { action: "invoice.create", entityType: "invoice" },
      paths: ["/invoices", "/dashboard"],
    },
  );
}

export async function updateInvoice(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseInvoiceInput(invoiceRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const issueDate = parsed.data.issueDate;
  const dueDate =
    parsed.data.dueDate && parsed.data.dueDate.length > 0
      ? parsed.data.dueDate
      : defaultDueDate(issueDate);

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const company = await getOrCreateCompanySettings(companyId);
      let lineValues;
      try {
        lineValues = buildLineValues(parsed.data.lines, company);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Invalid amount" };
      }
      const db = getDb();
      const [existing] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Invoice not found" };
      if (!canEditInvoice(existing.status as InvoiceStatus)) {
        return { ok: false, error: "Only draft invoices can be edited" };
      }
      const locked = periodLockError(company.booksLockedThrough, existing.issueDate, issueDate);
      if (locked) return { ok: false, error: locked };
      const rebillError = await checkRebillExpenses(
        companyId,
        parsed.data.clientId,
        rebilledExpenseIds(lineValues),
        id,
      );
      if (rebillError) return { ok: false, error: rebillError };
      const priced = await invoiceCurrencyFields(parsed.data, issueDate, lineValues);
      if (!priced.ok) return priced;

      const save = () => db.transaction(async (tx) => {
        await holdRebilledExpenses(tx, companyId, rebilledExpenseIds(lineValues));
        await tx
          .update(invoices)
          .set({
            clientId: parsed.data.clientId,
            issueDate,
            dueDate,
            notes: parsed.data.notes,
            ...priced.fields,
            pdfBlobPath: null,
          })
          .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)));

        await tx.delete(invoiceLineItems).where(
          and(
            eq(invoiceLineItems.invoiceId, id),
            rowOfCompany(invoiceLineItems.invoiceId, invoices, companyId),
          ),
        );
        await tx.insert(invoiceLineItems).values(
          lineValues.map((l) => ({ ...l, invoiceId: id })),
        );
      });
      try {
        await save();
      } catch (e) {
        if (e instanceof RebillChangedError) return { ok: false, error: e.message };
        throw e;
      }

      return { ok: true, id };
    },
    {
      audit: { action: "invoice.update", entityType: "invoice", entityId: id },
      paths: ["/invoices", `/invoices/${id}`, "/dashboard"],
    },
  );
}

const CREDITED_INVOICE_VOID_ERROR =
  "This invoice has credit notes, so it can't be voided. Raise a credit note for the rest instead.";
const WRITTEN_OFF_INVOICE_VOID_ERROR =
  "This invoice has a write-off. Remove the write-off before voiding it.";

/** Why an invoice with credit notes or write-offs can't be voided, if it can't. */
function adjustedInvoiceVoidError(adj: {
  creditedPence: number;
  writtenOffPence: number;
}): string | null {
  if (adj.creditedPence > 0) return CREDITED_INVOICE_VOID_ERROR;
  if (adj.writtenOffPence > 0) return WRITTEN_OFF_INVOICE_VOID_ERROR;
  return null;
}

/**
 * Void the invoice under its row lock, so a credit note or write-off (which
 * take the same lock) can't land between the check and the status change.
 * Returns why it can't be voided, or null once it is.
 */
async function voidUnderLock(companyId: string, id: string): Promise<string | null> {
  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`select id from invoices where id = ${id} and company_id = ${companyId} for update`,
    );
    const [inv] = await tx
      .select({ status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)))
      .limit(1);
    if (!inv) return "Invoice not found";
    const from = storedStatus(inv.status);
    if (!canTransition(from, "void")) return `Cannot void an invoice in status "${from}"`;
    const adjustedError = adjustedInvoiceVoidError(
      await creditAdjustmentForInvoice(tx, companyId, id),
    );
    if (adjustedError) return adjustedError;
    await tx
      .update(invoices)
      .set({ status: "void" })
      .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)));
    return null;
  });
}

export async function voidInvoice(id: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const db = getDb();
      const [existing] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Invoice not found" };

      const from = storedStatus(existing.status);
      if (!canTransition(from, "void")) {
        return { ok: false, error: `Cannot void an invoice in status "${from}"` };
      }
      const locked = await checkPeriodOpen(companyId, existing.issueDate);
      if (locked) return { ok: false, error: locked };

      const voidError = await voidUnderLock(companyId, id);
      if (voidError) return { ok: false, error: voidError };

      return { ok: true, id };
    },
    {
      audit: { action: "invoice.void", entityType: "invoice", entityId: id },
      paths: ["/invoices", `/invoices/${id}`, "/dashboard"],
    },
  );
}

export async function sendInvoice(
  id: string,
  options: {
    confirmedImported?: boolean;
    /**
     * Include the "View and pay online" link. Only asked of companies that take
     * card payments, and off unless chosen, so clients pay by bank transfer.
     */
    paymentLink?: boolean;
  } = {},
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const detail = await getInvoiceDetail(companyId, id);
      if (!detail) return { ok: false, error: "Invoice not found" };

      const from = storedStatus(detail.invoice.status);
      if (from !== "draft" && from !== "sent") {
        return { ok: false, error: `Cannot send an invoice in status "${from}"` };
      }
      if (!detail.client.email) {
        return { ok: false, error: "Client has no email address" };
      }
      if (detail.invoice.source === "import" && !options.confirmedImported) {
        return { ok: false, error: "Confirm before emailing an imported invoice" };
      }
      if (from === "draft") {
        const locked = await checkPeriodOpen(companyId, detail.invoice.issueDate);
        if (locked) return { ok: false, error: locked };
      }

      // Kept on the invoice so reminders follow the same choice.
      const company = await getCompanySettings(companyId);
      const emailPaymentLink =
        onlinePaymentsStatus(company) === "enabled" ? options.paymentLink === true : true;
      await getDb()
        .update(invoices)
        .set({ emailPaymentLink })
        .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)));

      const jobId = await enqueueSendJob("invoice_send", companyId, id, localUserId);
      const delivered = await processSendJob(jobId);
      if (!delivered.ok) {
        return {
          ok: false,
          error: delivered.error ?? "Failed to send invoice. It will retry automatically.",
        };
      }

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "invoice.send",
        entityType: "invoice",
        entityId: id,
        meta: { to: detail.client.email, jobId, paymentLink: emailPaymentLink },
      });

      return { ok: true, id };
    },
    { paths: ["/invoices", `/invoices/${id}`, "/dashboard"] },
  );
}

const updateStatusSchema = z.object({
  status: z.enum(["draft", "sent", "paid", "void"]),
});

export async function updateInvoiceStatus(
  id: string,
  status: string,
): Promise<ActionResult> {
  const parsed = updateStatusSchema.safeParse({ status });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid status" };
  }

  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const detail = await getInvoiceDetail(companyId, id);
      if (!detail) return { ok: false, error: "Invoice not found" };

      const current = detail.invoice.status as InvoiceStatus;
      const target = parsed.data.status;

      if (!canTransition(current, target)) {
        return {
          ok: false,
          error: `Cannot change status from ${current} to ${target}`,
        };
      }

      const db = getDb();
      const [existing] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)))
        .limit(1);
      if (!existing) return { ok: false, error: "Invoice not found" };
      // Sending or voiding moves the invoice into or out of the books.
      if (target === "void" || (target === "sent" && storedStatus(current) === "draft")) {
        const locked = await checkPeriodOpen(companyId, existing.issueDate);
        if (locked) return { ok: false, error: locked };
      }

      if (target === "void") {
        const voidError = await voidUnderLock(companyId, id);
        if (voidError) return { ok: false, error: voidError };
      } else {
        const now = new Date();
        await db
          .update(invoices)
          .set({
            status: target,
            sentAt: target === "sent" ? (existing.sentAt ?? now) : existing.sentAt,
            paidAt: target === "paid" ? now : existing.paidAt,
          })
          .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)));
      }

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "invoice.status",
        entityType: "invoice",
        entityId: id,
        meta: { from: storedStatus(current), to: target },
      });

      return { ok: true, id };
    },
    { paths: ["/invoices", `/invoices/${id}`, "/dashboard"] },
  );
}
