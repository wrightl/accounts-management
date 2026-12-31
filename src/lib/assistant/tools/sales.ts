import "server-only";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { creditNotes, orders, quotes } from "@/db/schema";
import { getCreditNoteDetail, listCreditNotePage } from "@/lib/credit-notes/queries";
import { todayIsoDate } from "@/lib/dates";
import { listRecurringInvoicePage } from "@/lib/invoices/recurring-queries";
import { LIST_PAGE_SIZE } from "@/lib/list-paging";
import { formatMoney } from "@/lib/money";
import { getOrderDetail, listOrderPage, ORDER_STATUSES } from "@/lib/orders/queries";
import { getQuoteDetail, listQuotePage } from "@/lib/quotes/queries";
import type { QuoteStatus } from "@/lib/quotes/status";
import { defineTool, pageInfo, pageNumber, type AssistantTool } from "./define";

const QUOTE_STATUS_VALUES = ["draft", "sent", "accepted", "declined"] as const satisfies readonly QuoteStatus[];

const searchText = z.string().min(1).max(80).optional();
const documentNumber = z.object({ number: z.string().min(1).max(40) });
const NEWEST = { sort: "created", dir: "desc" } as const;

/** The document this company gave this number, however it's capitalised. */
async function findByNumber(
  table: typeof quotes | typeof orders | typeof creditNotes,
  companyId: string,
  number: string,
): Promise<string | null> {
  const [row] = await getDb()
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.companyId, companyId), sql`lower(${table.number}) = ${number.trim().toLowerCase()}`))
    .limit(1);
  return row?.id ?? null;
}

const clientName = (c: { name: string; companyName: string | null }) => c.companyName || c.name;

function documentLines(
  lines: { description: string; quantity: number; unitPricePence: number; vatRate: number; discountPercent: number }[],
  currency: string,
) {
  return lines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unitPrice: formatMoney(l.unitPricePence, currency),
    vatRate: `${l.vatRate}%`,
    discount: l.discountPercent ? `${l.discountPercent}%` : null,
  }));
}

/** When each part of a quote or order is due: a fixed amount or a share, by a date or after some days. */
function paymentSchedule(
  milestones: {
    label: string;
    amountPence: number | null;
    percentBasisPoints: number | null;
    dueDate: string | null;
    dueInDays: number | null;
  }[],
  currency: string,
) {
  return milestones.map((m) => ({
    label: m.label,
    amount: m.amountPence != null ? formatMoney(m.amountPence, currency) : `${(m.percentBasisPoints ?? 0) / 100}%`,
    due: m.dueDate ?? (m.dueInDays != null ? `${m.dueInDays} days after invoicing` : null),
  }));
}

/** Quotes and orders aren't in the accountant pack, so those need accounts:read, as their pages do. */
export const SALES_TOOLS: readonly AssistantTool[] = [
  defineTool({
    name: "search_quotes",
    description: "Find quotes by client name or quote number, and status. Newest first.",
    permission: "accounts:read",
    href: "/quotes",
    inputSchema: z.object({
      text: searchText,
      status: z.enum(QUOTE_STATUS_VALUES).optional(),
      page: pageNumber,
    }),
    execute: async ({ companyId, sources }, { text, status, page }) => {
      sources.push("Quotes");
      const found = await listQuotePage(companyId, { q: text, status, ...NEWEST, page, pageSize: LIST_PAGE_SIZE });
      return {
        ...pageInfo(found),
        quotes: found.rows.map((q) => ({
          number: q.number,
          version: q.versionLabel,
          client: q.clientName,
          status: q.status,
          issued: q.issueDate,
          total: q.grossFormatted,
        })),
      };
    },
  }),
  defineTool({
    name: "get_quote",
    description: "One quote in full by its number: lines, payment schedule, dates and whether it was accepted.",
    permission: "accounts:read",
    href: "/quotes",
    inputSchema: documentNumber,
    execute: async ({ companyId, sources }, { number }) => {
      const id = await findByNumber(quotes, companyId, number);
      const detail = id ? await getQuoteDetail(companyId, id) : null;
      if (!detail) return { error: `No quote numbered ${number}.` };
      const { quote } = detail;
      sources.push(`Quote ${quote.reference}`);
      return {
        number: quote.number,
        version: quote.versionLabel,
        client: clientName(detail.client),
        status: quote.status,
        issued: quote.issueDate,
        validUntil: quote.validUntil,
        acceptedOn: quote.acceptedAt ? todayIsoDate(quote.acceptedAt) : null,
        declinedOn: quote.declinedAt ? todayIsoDate(quote.declinedAt) : null,
        net: formatMoney(quote.netMinor, quote.currency),
        total: quote.grossFormatted,
        lines: documentLines(detail.lines, quote.currency),
        paymentSchedule: paymentSchedule(detail.milestones, quote.currency),
        openInAlfa: `/quotes/${quote.id}`,
      };
    },
  }),
  defineTool({
    name: "search_orders",
    description:
      "Find orders (projects) by client name or order number, and status. Newest first, with the total in pounds of all matches except cancelled ones.",
    permission: "accounts:read",
    href: "/orders",
    inputSchema: z.object({
      text: searchText,
      status: z.enum(ORDER_STATUSES).optional(),
      page: pageNumber,
    }),
    execute: async ({ companyId, sources }, { text, status, page }) => {
      sources.push("Orders");
      const found = await listOrderPage(companyId, { q: text, status, ...NEWEST, page, pageSize: LIST_PAGE_SIZE });
      return {
        ...pageInfo(found),
        totalWithoutCancelled: found.totalFormatted,
        orders: found.rows.map((o) => ({
          number: o.number,
          client: o.clientName,
          quote: o.quoteNumber,
          status: o.status,
          issued: o.issueDate,
          total: o.grossFormatted,
        })),
      };
    },
  }),
  defineTool({
    name: "get_order",
    description:
      "One order (project) in full by its number: lines, payment schedule, the invoices raised from it and what's left to invoice.",
    permission: "accounts:read",
    href: "/orders",
    inputSchema: documentNumber,
    execute: async ({ companyId, sources }, { number }) => {
      const id = await findByNumber(orders, companyId, number);
      const detail = id ? await getOrderDetail(companyId, id) : null;
      if (!detail) return { error: `No order numbered ${number}.` };
      const { order } = detail;
      sources.push(`Order ${order.number}`);
      return {
        number: order.number,
        client: clientName(detail.client),
        quote: detail.quote?.number ?? null,
        status: order.status,
        issued: order.issueDate,
        net: formatMoney(order.netMinor, order.currency),
        total: order.grossFormatted,
        lines: documentLines(detail.lines, order.currency),
        paymentSchedule: paymentSchedule(detail.milestones, order.currency),
        invoices: detail.invoices.map((i) => ({
          number: i.number,
          status: i.status,
          issued: i.issueDate,
          due: i.dueDate,
          total: i.grossFormatted,
        })),
        leftToInvoice: detail.remainingFormatted,
        openInAlfa: `/orders/${order.id}`,
      };
    },
  }),
  defineTool({
    name: "search_credit_notes",
    description:
      "Find credit notes by client name, credit note number or invoice number, and status. Newest first, with the total in pounds of all matches except void ones.",
    permission: "records:read",
    href: "/credit-notes",
    inputSchema: z.object({
      text: searchText,
      status: z.enum(["issued", "void"]).optional(),
      page: pageNumber,
    }),
    execute: async ({ companyId, recordScope, sources }, { text, status, page }) => {
      sources.push("Credit notes");
      const found = await listCreditNotePage(companyId, {
        scope: recordScope,
        q: text,
        status,
        ...NEWEST,
        page,
        pageSize: LIST_PAGE_SIZE,
      });
      return {
        ...pageInfo(found),
        totalWithoutVoid: found.totalFormatted,
        creditNotes: found.rows.map((c) => ({
          number: c.number,
          client: c.clientName,
          invoice: c.invoiceNumber,
          status: c.status,
          issued: c.issueDate,
          total: c.grossFormatted,
        })),
      };
    },
  }),
  defineTool({
    name: "get_credit_note",
    description: "One credit note in full by its number: the invoice it reduces, lines, reason and any refund.",
    permission: "records:read",
    href: "/credit-notes",
    inputSchema: documentNumber,
    execute: async ({ companyId, recordScope, sources }, { number }) => {
      const id = await findByNumber(creditNotes, companyId, number);
      const detail = id ? await getCreditNoteDetail(companyId, id, recordScope) : null;
      if (!detail) return { error: `No credit note numbered ${number}.` };
      const { creditNote: note } = detail;
      sources.push(`Credit note ${note.number}`);
      return {
        number: note.number,
        client: clientName(detail.client),
        invoice: detail.invoice.number,
        status: note.status,
        issued: note.issueDate,
        reason: note.reason,
        net: note.netFormatted,
        vat: note.vatFormatted,
        total: note.grossFormatted,
        lines: documentLines(detail.lines, note.currency),
        refunded: note.refundedFormatted,
        openInAlfa: `/credit-notes/${note.id}`,
      };
    },
  }),
  defineTool({
    name: "recurring_invoices",
    description:
      "Schedules that create invoices automatically: client, how often, the next date, the amount each time before VAT, and whether each is sent or left as a draft. Newest first.",
    permission: "records:read",
    href: "/recurring-invoices",
    inputSchema: z.object({ page: pageNumber }),
    execute: async ({ companyId, sources }, { page }) => {
      sources.push("Recurring invoices");
      const found = await listRecurringInvoicePage(companyId, { page, pageSize: LIST_PAGE_SIZE });
      return {
        ...pageInfo(found),
        schedules: found.rows.map((r) => ({
          name: r.name,
          client: r.clientName,
          repeats: r.scheduleLabel,
          nextInvoice: r.enabled ? r.nextRunOn : null,
          status: r.enabled ? "on" : "paused",
          whenCreated: r.onGenerate === "send" ? "sent to the client" : "left as a draft",
          amountBeforeVat: r.grossFormatted,
          invoicesSoFar: r.occurrenceCount,
          endsOn: r.endsOn,
          endsAfter: r.maxOccurrences,
        })),
      };
    },
  }),
];
