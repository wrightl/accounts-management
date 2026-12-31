import "server-only";
import type { StoredLineTax } from "@/lib/tax-codes";
import { and, asc, count, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { getDb } from "@/db";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import {
  clients,
  invoices,
  orderLineItems,
  orderPaymentMilestones,
  orders,
  quotes,
} from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { type ListPaging, fetchPage } from "@/lib/list-paging";
import { formatDocumentAmount, formatGBP, formatMoney } from "@/lib/money";
import { sortExpr, sortNumbered, sortRank, sortText } from "@/lib/sql-paging";
import type { TableSort } from "@/lib/table-sort";
import {
  effectiveStatus,
  todayIsoDate,
  type InvoiceStatus,
} from "@/lib/invoices/status";
import {
  getUsedMilestoneIds,
  resolveMilestoneAmountPence,
  sumInvoicedForOrder,
} from "@/lib/orders/invoice-from-order";
import type { PaymentMilestoneInput } from "@/lib/quotes/payment-schedule";

export type OrderSortColumn = "created" | "number" | "client" | "quote" | "status" | "total";
export const ORDER_STATUSES = ["draft", "active", "completed", "cancelled"] as const;
type OrderStatus = (typeof ORDER_STATUSES)[number];

function orderListOrderBy({ sort, dir }: TableSort<OrderSortColumn>): SQL[] {
  const by = sortExpr(dir);
  const tiebreak = [desc(orders.createdAt), desc(orders.id)];
  switch (sort) {
    case "number":
      return [...sortNumbered(dir, orders.number), ...tiebreak];
    case "client":
      return [by(sortText(clientDisplayNameSql)), ...tiebreak];
    case "quote":
      return [...sortNumbered(dir, quotes.number), ...tiebreak];
    case "status":
      return [by(sortRank(orders.status, ORDER_STATUSES)), ...tiebreak];
    case "total":
      return [by(orders.grossPence), ...tiebreak];
    case "created":
      return dir === "asc" ? [asc(orders.createdAt), asc(orders.id)] : tiebreak;
  }
}

/** One page of the orders list, sorted in the database. */
export async function listOrderPage(
  companyId: string,
  options: {
    status?: OrderStatus;
    /** Matches the order number or client name. */
    q?: string;
  } & TableSort<OrderSortColumn> &
    ListPaging,
) {
  const db = getDb();
  const pattern = options.q ? bankSearchPattern(options.q) : null;
  const where = and(
    eq(orders.companyId, companyId),
    options.status ? eq(orders.status, options.status) : undefined,
    pattern ? or(ilike(orders.number, pattern), ilike(clientDisplayNameSql, pattern)) : undefined,
  );
  const clientJoin = and(eq(orders.clientId, clients.id), eq(clients.companyId, companyId));
  const quoteJoin = and(eq(orders.quoteId, quotes.id), eq(quotes.companyId, companyId));
  let totalPence = 0;
  let cancelledCount = 0;
  const page = await fetchPage(
    options,
    async () => {
      const [row] = await db
        .select({
          n: count(),
          // Cancelled orders are listed but won't be billed, so the total leaves them out.
          total: sql<number>`coalesce(sum(${orders.grossPence}) filter (where ${orders.status} <> 'cancelled'), 0)`.mapWith(Number),
          cancelled: sql<number>`count(*) filter (where ${orders.status} = 'cancelled')`.mapWith(Number),
        })
        .from(orders)
        .innerJoin(clients, clientJoin)
        .where(where);
      totalPence = row?.total ?? 0;
      cancelledCount = row?.cancelled ?? 0;
      return row?.n ?? 0;
    },
    ({ limit, offset }) =>
      db
        .select({
          id: orders.id,
          number: orders.number,
          status: orders.status,
          issueDate: orders.issueDate,
          grossPence: orders.grossPence,
          grossMinor: orders.grossMinor,
          currency: orders.currency,
          clientName: clientDisplayNameSql.as("client_name"),
          quoteNumber: quotes.number,
        })
        .from(orders)
        .innerJoin(clients, clientJoin)
        .leftJoin(quotes, quoteJoin)
        .where(where)
        .orderBy(...orderListOrderBy(options))
        .limit(limit)
        .offset(offset),
  );
  return {
    ...page,
    rows: page.rows.map((r) => ({
      ...r,
      grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
    })),
    /** Sterling gross of every order listed, across all pages, cancelled ones left out. */
    totalPence,
    totalFormatted: formatGBP(totalPence),
    /** How many listed orders are cancelled, and so not in the total. */
    cancelledCount,
  };
}

export async function getOrderDetail(companyId: string, id: string) {
  const db = getDb();
  const rows = await db
    .select({ order: orders, client: clients, quote: quotes })
    .from(orders)
    .innerJoin(clients, and(eq(orders.clientId, clients.id), eq(clients.companyId, orders.companyId)))
    .leftJoin(quotes, and(eq(orders.quoteId, quotes.id), eq(quotes.companyId, orders.companyId)))
    .where(and(eq(orders.id, id), eq(orders.companyId, companyId)))
    .limit(1);
  if (!rows[0]) return null;

  const lines = await db
    .select()
    .from(orderLineItems)
    .where(
      and(
        eq(orderLineItems.orderId, id),
        rowOfCompany(orderLineItems.orderId, orders, companyId),
      ),
    )
    .orderBy(orderLineItems.position);

  const milestones = await db
    .select()
    .from(orderPaymentMilestones)
    .where(
      and(
        eq(orderPaymentMilestones.orderId, id),
        rowOfCompany(orderPaymentMilestones.orderId, orders, companyId),
      ),
    )
    .orderBy(orderPaymentMilestones.position);

  const invoiceRows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
      grossMinor: invoices.grossMinor,
      currency: invoices.currency,
      paymentMilestoneId: invoices.paymentMilestoneId,
    })
    .from(invoices)
    .where(and(eq(invoices.orderId, id), eq(invoices.companyId, companyId)))
    .orderBy(desc(invoices.createdAt));

  const today = todayIsoDate();
  // In the order's currency.
  const priorInvoicedPence = await sumInvoicedForOrder(db, companyId, id);
  const usedMilestoneIds = await getUsedMilestoneIds(db, id);

  const order = rows[0].order;
  const remainingPence = Math.max(0, order.grossMinor - priorInvoicedPence);
  const money = (minor: number) => formatMoney(minor, order.currency);

  const availableMilestones = milestones
    .filter((m) => !usedMilestoneIds.has(m.id))
    .map((m) => {
      let amountPence: number;
      try {
        amountPence = resolveMilestoneAmountPence(m, order.grossMinor);
      } catch {
        amountPence = 0;
      }
      return {
        id: m.id,
        label: m.label,
        amountPence,
        amountFormatted: money(amountPence),
        dueDate: m.dueDate,
        dueInDays: m.dueInDays,
        disabled: amountPence > remainingPence,
      };
    });

  return {
    order: {
      ...order,
      grossFormatted: money(order.grossMinor),
    },
    client: rows[0].client,
    quote: rows[0].quote,
    lines,
    milestones,
    invoices: invoiceRows.map((inv) => ({
      ...inv,
      status: effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today),
      grossFormatted: formatMoney(inv.grossMinor, inv.currency),
    })),
    priorInvoicedPence,
    remainingPence,
    remainingFormatted: money(remainingPence),
    availableMilestones,
  };
}

export type OrderLineValue = {
  description: string;
  quantity: number;
  unitPricePence: number;
  discountPercent: number;
  position: number;
} & StoredLineTax;

export function milestoneRowsToInsert(
  orderId: string,
  milestones: PaymentMilestoneInput[],
) {
  return milestones.map((m) => ({
    orderId,
    label: m.label,
    amountPence: m.amountPence ?? null,
    percentBasisPoints: m.percentBasisPoints ?? null,
    dueDate: m.dueDate ?? null,
    dueInDays: m.dueInDays ?? null,
    position: m.position,
  }));
}

export function quoteMilestoneRowsToInsert(
  quoteId: string,
  milestones: PaymentMilestoneInput[],
) {
  return milestones.map((m) => ({
    quoteId,
    label: m.label,
    amountPence: m.amountPence ?? null,
    percentBasisPoints: m.percentBasisPoints ?? null,
    dueDate: m.dueDate ?? null,
    dueInDays: m.dueInDays ?? null,
    position: m.position,
  }));
}
