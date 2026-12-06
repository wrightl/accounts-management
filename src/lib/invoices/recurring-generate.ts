import { and, desc, eq, isNull } from "drizzle-orm";
import { documentColumns, documentRate } from "@/lib/document-rate";
import { getDb, hasDatabaseClient } from "@/db";
import {
  clients,
  companies,
  invoiceLineItems,
  invoices,
  recurringInvoices,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { carriedLineTax } from "@/lib/tax-codes";

import { allocateInvoiceNumber } from "@/lib/invoices/allocate";
import {
  computeNextRunOn,
  generatedThisPeriod,
  isRecurringExhausted,
  isScheduledMonth,
  periodPhrase,
  shouldDisableAfterGenerate,
  toFrequency,
  type RecurringCadence,
  type RecurringLineTemplate,
  type RecurringOnGenerate,
} from "@/lib/invoices/recurring";
import { defaultDueDate, todayIsoDate } from "@/lib/invoices/status";
import { enqueueSendJob, processSendJob } from "@/lib/outbox";

export type RecurringGenerateResult =
  | { skipped: "no database"; generated?: undefined }
  | {
      skipped?: undefined;
      generated: number;
      sent: number;
      draftFallback: number;
    };

export type GenerateOneOptions = {
  /** Override "today" for tests / generate-now. */
  today?: string;
};

/**
 * Generate draft (or auto-send) invoices from enabled recurring templates
 * for today's day-of-month, in the months each schedule runs in. Skips
 * suspended companies.
 */
export async function generateRecurringInvoices(
  options: GenerateOneOptions = {},
): Promise<RecurringGenerateResult> {
  if (!hasDatabaseClient()) {
    return { skipped: "no database" };
  }

  const today = options.today ?? todayIsoDate();
  const day = Number(today.slice(8, 10));
  const db = getDb();

  const templates = await db
    .select({
      id: recurringInvoices.id,
      companyId: recurringInvoices.companyId,
      clientId: recurringInvoices.clientId,
      name: recurringInvoices.name,
      lineTemplate: recurringInvoices.lineTemplate,
      notes: recurringInvoices.notes,
      currency: recurringInvoices.currency,
      dayOfMonth: recurringInvoices.dayOfMonth,
      frequency: recurringInvoices.frequency,
      anchorMonth: recurringInvoices.anchorMonth,
      onGenerate: recurringInvoices.onGenerate,
      endsOn: recurringInvoices.endsOn,
      maxOccurrences: recurringInvoices.maxOccurrences,
      occurrenceCount: recurringInvoices.occurrenceCount,
      lastGeneratedAt: recurringInvoices.lastGeneratedAt,
      paymentTermsDays: companies.invoicePaymentTermsDays,
      clientEmail: clients.email,
    })
    .from(recurringInvoices)
    .innerJoin(companies, eq(companies.id, recurringInvoices.companyId))
    .innerJoin(clients, and(eq(clients.id, recurringInvoices.clientId), eq(clients.companyId, recurringInvoices.companyId)))
    .where(
      and(
        eq(recurringInvoices.enabled, true),
        eq(recurringInvoices.dayOfMonth, day),
        isNull(companies.suspendedAt),
        // A demo company's invoices are rebuilt to today by a reset instead.
        eq(companies.isDemo, false),
      ),
    );

  let generated = 0;
  let sent = 0;
  let draftFallback = 0;

  for (const tmpl of templates) {
    // Quarterly and yearly schedules only run in their own months.
    if (!isScheduledMonth(today, cadenceOf(tmpl))) continue;
    const result = await generateFromTemplateRow(tmpl, today);
    if (result === "generated") generated++;
    else if (result === "sent") {
      generated++;
      sent++;
    } else if (result === "draft_fallback") {
      generated++;
      draftFallback++;
    }
  }

  return { generated, sent, draftFallback };
}

type TemplateRow = {
  id: string;
  companyId: string;
  clientId: string;
  name: string;
  lineTemplate: unknown;
  notes: string | null;
  /** Generated invoices are in this currency, at the rate for their issue date. */
  currency: string;
  dayOfMonth: number;
  frequency: string;
  anchorMonth: number | null;
  onGenerate: string;
  endsOn: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
  lastGeneratedAt: Date | null;
  paymentTermsDays: number;
  clientEmail: string | null;
};

function cadenceOf(tmpl: { frequency: string; anchorMonth: number | null }): RecurringCadence {
  return { frequency: toFrequency(tmpl.frequency), anchorMonth: tmpl.anchorMonth };
}

/**
 * Generate for a single template ("generate now"), on any day. Once per
 * period of the schedule (month, quarter or year): returns an error if the
 * period already has an invoice.
 */
export async function generateRecurringInvoiceForTemplate(
  templateId: string,
  options: GenerateOneOptions = {},
): Promise<
  | { ok: true; invoiceId: string; sent: boolean; draftFallback: boolean }
  | { ok: false; error: string }
> {
  if (!hasDatabaseClient()) {
    return { ok: false, error: "Database not configured" };
  }

  const today = options.today ?? todayIsoDate();
  const db = getDb();

  const rows = await db
    .select({
      id: recurringInvoices.id,
      companyId: recurringInvoices.companyId,
      clientId: recurringInvoices.clientId,
      name: recurringInvoices.name,
      lineTemplate: recurringInvoices.lineTemplate,
      notes: recurringInvoices.notes,
      currency: recurringInvoices.currency,
      dayOfMonth: recurringInvoices.dayOfMonth,
      frequency: recurringInvoices.frequency,
      anchorMonth: recurringInvoices.anchorMonth,
      onGenerate: recurringInvoices.onGenerate,
      endsOn: recurringInvoices.endsOn,
      maxOccurrences: recurringInvoices.maxOccurrences,
      occurrenceCount: recurringInvoices.occurrenceCount,
      lastGeneratedAt: recurringInvoices.lastGeneratedAt,
      enabled: recurringInvoices.enabled,
      paymentTermsDays: companies.invoicePaymentTermsDays,
      clientEmail: clients.email,
      suspendedAt: companies.suspendedAt,
    })
    .from(recurringInvoices)
    .innerJoin(companies, eq(companies.id, recurringInvoices.companyId))
    .innerJoin(clients, and(eq(clients.id, recurringInvoices.clientId), eq(clients.companyId, recurringInvoices.companyId)))
    .where(eq(recurringInvoices.id, templateId))
    .limit(1);

  const tmpl = rows[0];
  if (!tmpl) return { ok: false, error: "Recurring invoice not found" };
  if (tmpl.suspendedAt) {
    return { ok: false, error: "Company is suspended" };
  }
  if (!tmpl.enabled) {
    return { ok: false, error: "Template is paused" };
  }

  const outcome = await generateFromTemplateRow(tmpl, today);
  if (outcome === "skipped_period") {
    return {
      ok: false,
      error: `Already generated an invoice for this template ${periodPhrase(toFrequency(tmpl.frequency))}`,
    };
  }
  if (outcome === "skipped_exhausted") {
    return { ok: false, error: "Template has ended (date or occurrence limit)" };
  }
  if (outcome === "skipped_empty") {
    return { ok: false, error: "Template has no line items" };
  }
  if (outcome === "skipped_rate") {
    return {
      ok: false,
      error: `Couldn't get the Bank of England ${tmpl.currency} rate for today. Try again later.`,
    };
  }
  if (outcome === "skipped") {
    return { ok: false, error: "Could not generate invoice" };
  }

  const latest = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.recurringInvoiceId, templateId))
    .orderBy(desc(invoices.createdAt))
    .limit(1);

  const invoiceId = latest[0]?.id;
  if (!invoiceId) {
    return { ok: false, error: "Invoice was not created" };
  }

  return {
    ok: true,
    invoiceId,
    sent: outcome === "sent",
    draftFallback: outcome === "draft_fallback",
  };
}

/** Another run generated this template's invoice for the period first. */
class AlreadyGeneratedError extends Error {}

type GenerateOutcome =
  | "generated"
  | "sent"
  | "draft_fallback"
  | "skipped_period"
  | "skipped_exhausted"
  | "skipped_empty"
  | "skipped_rate"
  | "skipped";

async function generateFromTemplateRow(
  tmpl: TemplateRow,
  today: string,
): Promise<GenerateOutcome> {
  if (
    isRecurringExhausted({
      today,
      endsOn: tmpl.endsOn,
      maxOccurrences: tmpl.maxOccurrences,
      occurrenceCount: tmpl.occurrenceCount,
    })
  ) {
    return "skipped_exhausted";
  }

  const cadence = cadenceOf(tmpl);
  if (generatedThisPeriod(today, tmpl.lastGeneratedAt, cadence)) return "skipped_period";

  const lines = tmpl.lineTemplate as RecurringLineTemplate[];
  if (!Array.isArray(lines) || lines.length === 0) return "skipped_empty";

  // The rate for the invoice's issue date, fetched before the transaction.
  // Without one the invoice isn't generated rather than booked at a guess;
  // the user is told and can generate it once the rate is available.
  const rate = await documentRate(tmpl.currency, today);
  if (!rate.ok) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "recurring.generate.no_rate",
        templateId: tmpl.id,
        currency: tmpl.currency,
      }),
    );
    try {
      const { notify } = await import("@/lib/notifications");
      await notify({
        companyId: tmpl.companyId,
        type: "recurring.failed",
        title: `${tmpl.name} invoice not generated`,
        body: `Alfa couldn't get the Bank of England ${tmpl.currency} rate for ${today}, so this invoice wasn't created. Use Generate now once the rate is available.`,
        href: `/recurring-invoices/${tmpl.id}`,
        entityType: "recurring_invoice",
        entityId: tmpl.id,
        // Once per template and day, however often the run or Generate now retries.
        dedupeKey: `recurring.failed:${tmpl.id}:${today}`,
      });
    } catch {
      // The log above still records it.
    }
    return "skipped_rate";
  }
  const totals = documentColumns(
    lines.map((l) => ({
      quantity: l.quantity,
      unitPricePence: l.unitPricePence,
      vatRate: l.vatRate ?? 0,
      discountPercent: l.discountPercent ?? 0,
    })),
    rate.rate,
  );

  const dueDate = defaultDueDate(today, tmpl.paymentTermsDays ?? 14);
  const onGenerate = (
    tmpl.onGenerate === "send" ? "send" : "draft"
  ) as RecurringOnGenerate;

  const db = getDb();
  let invoiceId: string;

  try {
    invoiceId = await db.transaction(async (tx) => {
      // Re-check under a row lock: overlapping runs (duplicate cron delivery,
      // manual /api/cron/recurring) both passed the unlocked check above.
      const [locked] = await tx
        .select({
          enabled: recurringInvoices.enabled,
          lastGeneratedAt: recurringInvoices.lastGeneratedAt,
        })
        .from(recurringInvoices)
        .where(eq(recurringInvoices.id, tmpl.id))
        .for("update");
      if (!locked?.enabled || generatedThisPeriod(today, locked.lastGeneratedAt, cadence)) {
        throw new AlreadyGeneratedError();
      }

      const number = await allocateInvoiceNumber(tx, tmpl.companyId, today);
      const [inv] = await tx
        .insert(invoices)
        .values({
          companyId: tmpl.companyId,
          number,
          clientId: tmpl.clientId,
          status: "draft",
          issueDate: today,
          dueDate,
          notes: tmpl.notes,
          recurringInvoiceId: tmpl.id,
          ...totals,
        })
        .returning({ id: invoices.id });

      const [company] = await tx
        .select({ vatRegistered: companies.vatRegistered })
        .from(companies)
        .where(eq(companies.id, tmpl.companyId));
      await tx.insert(invoiceLineItems).values(
        lines.map((l, i) => ({
          invoiceId: inv.id,
          description: l.description,
          quantity: l.quantity,
          unitPricePence: l.unitPricePence,
          ...carriedLineTax(l, company ?? { vatRegistered: false }),
          discountPercent: l.discountPercent ?? 0,
          position: i,
        })),
      );

      const generatedAt = new Date(`${today}T12:00:00Z`);
      const newCount = tmpl.occurrenceCount + 1;
      const nextRunOn = computeNextRunOn(tmpl.dayOfMonth, today, generatedAt, cadence);
      const disable = shouldDisableAfterGenerate({
        nextRunOn,
        endsOn: tmpl.endsOn,
        maxOccurrences: tmpl.maxOccurrences,
        occurrenceCount: newCount,
      });

      await tx
        .update(recurringInvoices)
        .set({
          lastGeneratedAt: generatedAt,
          occurrenceCount: newCount,
          nextRunOn,
          ...(disable ? { enabled: false } : {}),
        })
        .where(eq(recurringInvoices.id, tmpl.id));

      return inv.id;
    });
  } catch (e) {
    if (e instanceof AlreadyGeneratedError) return "skipped_period";
    console.error(
      JSON.stringify({
        level: "error",
        msg: "recurring.generate.failed",
        templateId: tmpl.id,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
    return "skipped";
  }

  await writeAudit({
    companyId: tmpl.companyId,
    actorUserId: null,
    action: "invoice.create",
    entityType: "invoice",
    entityId: invoiceId,
    meta: { source: "recurring", recurringInvoiceId: tmpl.id },
  });

  if (onGenerate === "send") {
    if (!tmpl.clientEmail?.trim()) {
      return "draft_fallback";
    }
    try {
      const jobId = await enqueueSendJob(
        "invoice_send",
        tmpl.companyId,
        invoiceId,
      );
      const delivered = await processSendJob(jobId);
      if (!delivered.ok) {
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "recurring.send.fallback_draft",
            invoiceId,
            error: delivered.error,
          }),
        );
        return "draft_fallback";
      }
      await writeAudit({
        companyId: tmpl.companyId,
        actorUserId: null,
        action: "invoice.send",
        entityType: "invoice",
        entityId: invoiceId,
        meta: {
          source: "recurring",
          recurringInvoiceId: tmpl.id,
          to: tmpl.clientEmail,
          jobId,
        },
      });

      const { notify } = await import("@/lib/notifications");
      await notify({
        companyId: tmpl.companyId,
        type: "recurring.sent",
        title: `${tmpl.name} invoice sent`,
        body: "A recurring invoice was generated and emailed.",
        href: `/invoices/${invoiceId}`,
        entityType: "invoice",
        entityId: invoiceId,
      });

      return "sent";
    } catch (e) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "recurring.send.error",
          invoiceId,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
      return "draft_fallback";
    }
  }

  return "generated";
}
