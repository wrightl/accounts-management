import "server-only";
import { and, count, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, invoices, recurringInvoices } from "@/db/schema";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import { formatDocumentAmount, formatMoney, lineNetPence } from "@/lib/money";
import {
  effectiveStatus,
  todayIsoDate,
  type InvoiceStatus,
} from "@/lib/invoices/status";
import {
  describeSchedule,
  shortScheduleLabel,
  toFrequency,
  type RecurringLineTemplate,
} from "@/lib/invoices/recurring";
import { type ListPaging, fetchPage } from "@/lib/list-paging";

function recurringListQuery(companyId: string) {
  return getDb()
    .select({
      id: recurringInvoices.id,
      name: recurringInvoices.name,
      clientId: recurringInvoices.clientId,
      clientName: clientDisplayNameSql.as("client_name"),
      dayOfMonth: recurringInvoices.dayOfMonth,
      frequency: recurringInvoices.frequency,
      anchorMonth: recurringInvoices.anchorMonth,
      onGenerate: recurringInvoices.onGenerate,
      endsOn: recurringInvoices.endsOn,
      maxOccurrences: recurringInvoices.maxOccurrences,
      occurrenceCount: recurringInvoices.occurrenceCount,
      nextRunOn: recurringInvoices.nextRunOn,
      enabled: recurringInvoices.enabled,
      lastGeneratedAt: recurringInvoices.lastGeneratedAt,
      lineTemplate: recurringInvoices.lineTemplate,
      currency: recurringInvoices.currency,
      createdAt: recurringInvoices.createdAt,
    })
    .from(recurringInvoices)
    .innerJoin(
      clients,
      and(eq(recurringInvoices.clientId, clients.id), eq(clients.companyId, companyId)),
    )
    .where(eq(recurringInvoices.companyId, companyId))
    .orderBy(desc(recurringInvoices.createdAt), desc(recurringInvoices.id));
}

type RecurringListRow = Awaited<ReturnType<typeof recurringListQuery>>[number];

function toRecurringListItem(r: RecurringListRow) {
  const lines = (r.lineTemplate as RecurringLineTemplate[]) ?? [];
  const grossPence = lines.reduce((acc, l) => acc + lineNetPence(l), 0);
  return {
    id: r.id,
    name: r.name,
    clientId: r.clientId,
    clientName: r.clientName,
    dayOfMonth: r.dayOfMonth,
    scheduleLabel: shortScheduleLabel(r.dayOfMonth, {
      frequency: toFrequency(r.frequency),
      anchorMonth: r.anchorMonth,
    }),
    onGenerate: r.onGenerate as "draft" | "send",
    endsOn: r.endsOn,
    maxOccurrences: r.maxOccurrences,
    occurrenceCount: r.occurrenceCount,
    nextRunOn: r.nextRunOn,
    enabled: r.enabled,
    lastGeneratedAt: r.lastGeneratedAt,
    createdAt: r.createdAt,
    /** In the template's currency. */
    grossPence,
    currency: r.currency,
    grossFormatted: formatMoney(grossPence, r.currency),
  };
}

export async function listRecurringInvoices(companyId: string) {
  return (await recurringListQuery(companyId)).map(toRecurringListItem);
}

/** One page of recurring schedules, newest first. */
export async function listRecurringInvoicePage(companyId: string, paging: ListPaging) {
  const page = await fetchPage(
    paging,
    async () =>
      (
        await getDb()
          .select({ n: count() })
          .from(recurringInvoices)
          .where(eq(recurringInvoices.companyId, companyId))
      )[0]?.n ?? 0,
    ({ limit, offset }) => recurringListQuery(companyId).limit(limit).offset(offset),
  );
  return { ...page, rows: page.rows.map(toRecurringListItem) };
}

export async function getRecurringInvoiceDetail(
  companyId: string,
  id: string,
) {
  const db = getDb();
  const rows = await db
    .select({
      template: recurringInvoices,
      client: clients,
    })
    .from(recurringInvoices)
    .innerJoin(clients, and(eq(recurringInvoices.clientId, clients.id), eq(clients.companyId, recurringInvoices.companyId)))
    .where(
      and(
        eq(recurringInvoices.id, id),
        eq(recurringInvoices.companyId, companyId),
      ),
    )
    .limit(1);

  if (!rows[0]) return null;

  const generated = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
      grossMinor: invoices.grossMinor,
      currency: invoices.currency,
      createdAt: invoices.createdAt,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.recurringInvoiceId, id),
        eq(invoices.companyId, companyId),
      ),
    )
    .orderBy(desc(invoices.createdAt));

  const today = todayIsoDate();
  const lines =
    (rows[0].template.lineTemplate as RecurringLineTemplate[]) ?? [];
  const grossPence = lines.reduce(
    (acc, l) => acc + lineNetPence(l),
    0,
  );

  const frequency = toFrequency(rows[0].template.frequency);
  return {
    template: {
      ...rows[0].template,
      frequency,
      scheduleDescription: describeSchedule(rows[0].template.dayOfMonth, {
        frequency,
        anchorMonth: rows[0].template.anchorMonth,
      }),
      onGenerate: rows[0].template.onGenerate as "draft" | "send",
      lineTemplate: lines,
      grossPence,
      grossFormatted: formatMoney(grossPence, rows[0].template.currency),
    },
    client: rows[0].client,
    generatedInvoices: generated.map((inv) => ({
      ...inv,
      status: effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today),
      grossFormatted: formatDocumentAmount(inv.grossMinor, inv.grossPence, inv.currency),
    })),
  };
}

export async function countGeneratedInvoices(
  companyId: string,
  recurringInvoiceId: string,
): Promise<number> {
  const db = getDb();
  const [row] = await db
    .select({ n: count() })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        eq(invoices.recurringInvoiceId, recurringInvoiceId),
      ),
    );
  return Number(row?.n ?? 0);
}

/** Resolve recurring template name for an invoice (invoice detail link). */
export async function getRecurringTemplateForInvoice(
  companyId: string,
  recurringInvoiceId: string | null | undefined,
): Promise<{ id: string; name: string } | null> {
  if (!recurringInvoiceId) return null;
  const db = getDb();
  const [row] = await db
    .select({
      id: recurringInvoices.id,
      name: recurringInvoices.name,
    })
    .from(recurringInvoices)
    .where(
      and(
        eq(recurringInvoices.id, recurringInvoiceId),
        eq(recurringInvoices.companyId, companyId),
      ),
    )
    .limit(1);
  return row ?? null;
}
