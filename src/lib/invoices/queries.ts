import "server-only";
import { invoiceCountsInAccounts } from "@/lib/invoices/accounts-scope";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lte,
  ne,
  or,
  sql,
  sum,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { getDb } from "@/db";
import {
  clients,
  creditNotes,
  invoiceWriteOffs,
  invoiceImportBatches,
  invoiceLineItems,
  invoices,
  orders,
  payments,
} from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import { formatDocumentAmount, formatGBP, formatMoney } from "@/lib/money";
import { isForeignDocumentCurrency } from "@/lib/currency";
import { creditAdjustmentsByInvoice } from "@/lib/credit-notes/adjustments";
import { invoiceAmountDue, invoiceRefundDue, settlementMinor, settlementPence } from "@/lib/invoices/balance";
import { invoiceInPack, type RecordScope } from "@/lib/accountant/record-scope";
import {
  effectiveStatus,
  todayIsoDate,
  type InvoiceStatus,
} from "@/lib/invoices/status";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { LIST_PAGE_SIZE } from "@/lib/list-paging";
import type { InvoiceListParams, InvoiceSortColumn } from "@/lib/invoices/list-params";
import type { SortDir } from "@/lib/table-sort";

export async function listInvoices(companyId: string, scope: RecordScope = "all") {
  const db = getDb();
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
      grossMinor: invoices.grossMinor,
      currency: invoices.currency,
      clientId: invoices.clientId,
      clientName: clientDisplayNameSql.as("client_name"),
      orderId: invoices.orderId,
      orderNumber: orders.number,
      sentAt: invoices.sentAt,
      paidAt: invoices.paidAt,
    })
    .from(invoices)
    .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
    .leftJoin(orders, and(eq(invoices.orderId, orders.id), eq(orders.companyId, invoices.companyId)))
    .where(and(eq(invoices.companyId, companyId), scope === "pack" ? invoiceInPack : undefined))
    .orderBy(desc(invoices.createdAt));

  const today = todayIsoDate();
  return rows.map((r) => ({
    ...r,
    status: effectiveStatus(r.status as InvoiceStatus, r.dueDate, today),
    grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
  }));
}

export type InvoiceListFilters = Partial<
  Pick<InvoiceListParams, "q" | "status" | "client" | "from" | "to" | "page">
> & {
  pageSize?: number;
  sort?: InvoiceSortColumn;
  dir?: SortDir;
  scope?: RecordScope;
};

/** Stored "overdue" is legacy and means sent; either is overdue once past due. */
function sentOrOverdue(): SQL {
  return inArray(invoices.status, ["sent", "overdue"]);
}

function invoiceListWhere(companyId: string, filters: InvoiceListFilters, today: string) {
  const conditions: (SQL | undefined)[] = [
    eq(invoices.companyId, companyId),
    filters.scope === "pack" ? invoiceInPack : undefined,
  ];
  const pattern = filters.q ? bankSearchPattern(filters.q) : null;
  if (pattern) {
    conditions.push(
      or(
        ilike(invoices.number, pattern),
        ilike(clientDisplayNameSql, pattern),
        ilike(orders.number, pattern),
      ),
    );
  }
  switch (filters.status) {
    case "overdue":
      conditions.push(sentOrOverdue(), sql`${invoices.dueDate} < ${today}`);
      break;
    case "sent":
      conditions.push(
        sentOrOverdue(),
        sql`(${invoices.dueDate} is null or ${invoices.dueDate} >= ${today})`,
      );
      break;
    case "draft":
    case "paid":
    case "void":
      conditions.push(eq(invoices.status, filters.status));
      break;
  }
  if (filters.client) conditions.push(eq(invoices.clientId, filters.client));
  // A list filter, not a figure: brought-forward invoices still show, so no invoiceCountsInAccounts.
  if (filters.from) conditions.push(gte(invoices.issueDate, filters.from));
  if (filters.to) conditions.push(lte(invoices.issueDate, filters.to));
  return and(...conditions);
}

function invoiceListOrderBy(
  column: InvoiceSortColumn = "created",
  dir: SortDir = "desc",
  today: string,
): SQL[] {
  const by = (expr: SQL | AnyColumn) =>
    dir === "asc" ? sql`${expr} asc nulls last` : sql`${expr} desc nulls last`;
  const tiebreak = [desc(invoices.createdAt), desc(invoices.id)];
  switch (column) {
    case "number":
      // Prefix, then trailing digits as a number, so INV-9 comes before INV-10.
      return [
        by(sql`lower(regexp_replace(${invoices.number}, '[0-9]+$', ''))`),
        by(sql`substring(${invoices.number} from '([0-9]+)$')::numeric`),
        by(sql`lower(${invoices.number})`),
        ...tiebreak,
      ];
    case "client":
      return [by(sql`lower(${clientDisplayNameSql})`), ...tiebreak];
    case "order":
      return [by(sql`lower(${orders.number})`), ...tiebreak];
    case "status":
      return [
        by(sql`case
          when ${invoices.status} = 'draft' then 0
          when ${invoices.status} in ('sent', 'overdue') and ${invoices.dueDate} < ${today} then 2
          when ${invoices.status} in ('sent', 'overdue') then 1
          when ${invoices.status} = 'paid' then 3
          when ${invoices.status} = 'void' then 4 end`),
        ...tiebreak,
      ];
    case "issued":
      return [by(invoices.issueDate), ...tiebreak];
    case "due":
      return [by(invoices.dueDate), ...tiebreak];
    case "total":
      return [by(invoices.grossPence), ...tiebreak];
    case "created":
      return dir === "asc" ? [asc(invoices.createdAt), asc(invoices.id)] : tiebreak;
  }
}

/** One page of the invoices list, filtered and sorted in the database. */
export async function listInvoicePage(companyId: string, filters: InvoiceListFilters = {}) {
  const db = getDb();
  const today = todayIsoDate();
  const pageSize = filters.pageSize ?? LIST_PAGE_SIZE;
  const where = invoiceListWhere(companyId, filters, today);
  const clientJoin = and(eq(invoices.clientId, clients.id), eq(clients.companyId, companyId));
  const orderJoin = and(eq(invoices.orderId, orders.id), eq(orders.companyId, companyId));

  const [countRow] = await db
    .select({
      total: count(),
      // Void invoices are listed but not owed, so the total leaves them out.
      grossPence: sql<number>`coalesce(sum(${invoices.grossPence}) filter (where ${invoices.status} <> 'void'), 0)`.mapWith(Number),
      voidCount: sql<number>`count(*) filter (where ${invoices.status} = 'void')`.mapWith(Number),
    })
    .from(invoices)
    .innerJoin(clients, clientJoin)
    .leftJoin(orders, orderJoin)
    .where(where);
  const total = countRow?.total ?? 0;
  const grossPence = countRow?.grossPence ?? 0;
  const voidCount = countRow?.voidCount ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, filters.page ?? 1), pageCount);

  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
      grossMinor: invoices.grossMinor,
      currency: invoices.currency,
      clientId: invoices.clientId,
      clientName: clientDisplayNameSql.as("client_name"),
      orderId: invoices.orderId,
      orderNumber: orders.number,
    })
    .from(invoices)
    .innerJoin(clients, clientJoin)
    .leftJoin(orders, orderJoin)
    .where(where)
    .orderBy(...invoiceListOrderBy(filters.sort, filters.dir, today))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    rows: rows.map((r) => ({
      ...r,
      status: effectiveStatus(r.status as InvoiceStatus, r.dueDate, today),
      grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
    })),
    total,
    /** Sterling gross of every invoice the filters match, across all pages, voids left out. */
    grossPence,
    grossFormatted: formatGBP(grossPence),
    /** How many of the matching invoices are void, and so not in the total. */
    voidCount,
    page,
    pageSize,
    pageCount,
  };
}

/**
 * What's still owed on each of these company invoices, after payments and
 * credit notes, in each invoice's own currency (minor units).
 */
export async function invoiceAmountsDue(
  companyId: string,
  list: { id: string; grossMinor: number }[],
): Promise<Map<string, number>> {
  const due = new Map<string, number>();
  if (list.length === 0) return due;
  const db = getDb();
  const ids = list.map((i) => i.id);
  const paidRows = await db
    .select({
      invoiceId: payments.invoiceId,
      total: sum(payments.amountMinor).mapWith(Number),
    })
    .from(payments)
    .where(
      and(
        inArray(payments.invoiceId, ids),
        rowOfCompany(payments.invoiceId, invoices, companyId),
      ),
    )
    .groupBy(payments.invoiceId);
  const paid = new Map(paidRows.map((r) => [r.invoiceId, r.total ?? 0]));
  const credits = await creditAdjustmentsByInvoice(db, companyId, ids);
  for (const inv of list) {
    due.set(
      inv.id,
      invoiceAmountDue(settlementMinor(inv, paid.get(inv.id) ?? 0, credits.get(inv.id))),
    );
  }
  return due;
}

export async function getInvoiceDetail(
  companyId: string,
  id: string,
  scope: RecordScope = "all",
) {
  const db = getDb();
  const rows = await db
    .select({
      invoice: invoices,
      client: clients,
      importFilename: invoiceImportBatches.filename,
    })
    .from(invoices)
    .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
    .leftJoin(
      invoiceImportBatches,
      and(
        eq(invoices.importBatchId, invoiceImportBatches.id),
        eq(invoiceImportBatches.companyId, companyId),
      ),
    )
    .where(
      and(
        eq(invoices.id, id),
        eq(invoices.companyId, companyId),
        scope === "pack" ? invoiceInPack : undefined,
      ),
    )
    .limit(1);

  if (!rows[0]) return null;

  const lines = await db
    .select()
    .from(invoiceLineItems)
    .where(
      and(
        eq(invoiceLineItems.invoiceId, id),
        rowOfCompany(invoiceLineItems.invoiceId, invoices, companyId),
      ),
    )
    .orderBy(invoiceLineItems.position);

  const paymentRows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.invoiceId, id), rowOfCompany(payments.invoiceId, invoices, companyId)))
    .orderBy(desc(payments.receivedAt));

  const creditNoteRows = await db
    .select({
      id: creditNotes.id,
      number: creditNotes.number,
      status: creditNotes.status,
      issueDate: creditNotes.issueDate,
      reason: creditNotes.reason,
      grossPence: creditNotes.grossPence,
      grossMinor: creditNotes.grossMinor,
      refundedPence: creditNotes.refundedPence,
      refundedMinor: creditNotes.refundedMinor,
    })
    .from(creditNotes)
    .where(and(eq(creditNotes.invoiceId, id), eq(creditNotes.companyId, companyId)))
    .orderBy(desc(creditNotes.createdAt));

  const [writeOffRow] = await db
    .select({ total: sum(invoiceWriteOffs.amountMinor).mapWith(Number) })
    .from(invoiceWriteOffs)
    .where(and(eq(invoiceWriteOffs.invoiceId, id), eq(invoiceWriteOffs.companyId, companyId)));
  const writtenOffMinor = writeOffRow?.total ?? 0;

  // Everything the client sees is in the invoice's currency.
  const paidMinor = paymentRows.reduce((acc, p) => acc + p.amountMinor, 0);
  const issuedCredits = creditNoteRows.filter((c) => c.status === "issued");
  const creditedMinor = issuedCredits.reduce((acc, c) => acc + c.grossMinor, 0);
  const refundedMinor = issuedCredits.reduce((acc, c) => acc + c.refundedMinor, 0);
  const inv = rows[0].invoice;
  const settlement = settlementMinor(inv, paidMinor, {
    creditedMinor,
    refundedMinor,
    writtenOffMinor,
  });
  const balanceMinor = invoiceAmountDue(settlement);
  const refundDueMinor = invoiceRefundDue(settlement);
  const money = (minor: number) => formatMoney(minor, inv.currency);
  const today = todayIsoDate();
  const status = effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today);

  return {
    invoice: {
      ...inv,
      status,
      grossFormatted: money(inv.grossMinor),
      netFormatted: money(inv.netMinor),
      vatFormatted: money(inv.vatMinor),
      /** Sterling book values; differ from the above only for a foreign invoice. */
      grossSterlingFormatted: formatGBP(inv.grossPence),
      vatSterlingFormatted: formatGBP(inv.vatPence),
      importFilename: rows[0].importFilename,
    },
    client: rows[0].client,
    lines,
    payments: paymentRows.map((p) => ({
      ...p,
      amountFormatted: isForeignDocumentCurrency(inv.currency)
        ? `${formatDocumentAmount(p.amountMinor, p.amountPence, inv.currency)}${p.amountPenceEstimated ? " est." : ""}`
        : money(p.amountMinor),
    })),
    creditNotes: creditNoteRows.map((c) => ({
      ...c,
      grossFormatted: money(c.grossMinor),
    })),
    // Settlement figures below are in the invoice's currency.
    paidMinor,
    paidFormatted: money(paidMinor),
    creditedMinor,
    creditedFormatted: money(creditedMinor),
    /** Gross still available to credit (gross less issued credit notes). */
    creditableMinor: Math.max(0, inv.grossMinor - creditedMinor),
    refundedMinor,
    balanceMinor,
    balanceFormatted: money(balanceMinor),
    refundDueMinor,
    refundDueFormatted: money(refundDueMinor),
  };
}

export interface DashboardKpis {
  outstandingPence: number;
  /** Invoices with something still owed on them. */
  outstandingCount: number;
  overduePence: number;
  invoicedThisMonthPence: number;
  outstandingFormatted: string;
  overdueFormatted: string;
  invoicedThisMonthFormatted: string;
}

export async function getDashboardKpis(companyId: string): Promise<DashboardKpis> {
  const db = getDb();
  const today = todayIsoDate();
  const monthStart = `${today.slice(0, 7)}-01`;

  const open = await db
    .select({
      id: invoices.id,
      status: invoices.status,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        ne(invoices.status, "draft"),
        ne(invoices.status, "void"),
        ne(invoices.status, "paid"),
      ),
    );

  let outstandingPence = 0;
  let outstandingCount = 0;
  let overduePence = 0;

  if (open.length > 0) {
    const ids = open.map((i) => i.id);
    const paidByInvoice = await db
      .select({
        invoiceId: payments.invoiceId,
        total: sum(payments.amountPence).mapWith(Number),
      })
      .from(payments)
      .where(
        and(
          inArray(payments.invoiceId, ids),
          rowOfCompany(payments.invoiceId, invoices, companyId),
        ),
      )
      .groupBy(payments.invoiceId);

    const paidMap = new Map(paidByInvoice.map((r) => [r.invoiceId, r.total ?? 0]));
    const credits = await creditAdjustmentsByInvoice(db, companyId, ids);

    for (const inv of open) {
      const balance = invoiceAmountDue(settlementPence(inv, paidMap.get(inv.id) ?? 0, credits.get(inv.id)));
      if (balance === 0) continue;
      outstandingPence += balance;
      outstandingCount += 1;
      const eff = effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today);
      if (eff === "overdue") overduePence += balance;
    }
  }

  const [monthRow] = await db
    .select({
      total: sum(invoices.grossPence).mapWith(Number),
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        ne(invoices.status, "void"),
        ne(invoices.status, "draft"),
        invoiceCountsInAccounts,
        gte(invoices.issueDate, monthStart),
        lte(invoices.issueDate, today),
      ),
    );

  const invoicedThisMonthPence = monthRow?.total ?? 0;

  return {
    outstandingPence,
    outstandingCount,
    overduePence,
    invoicedThisMonthPence,
    outstandingFormatted: formatGBP(outstandingPence),
    overdueFormatted: formatGBP(overduePence),
    invoicedThisMonthFormatted: formatGBP(invoicedThisMonthPence),
  };
}

/** Open imported invoices nobody is chasing yet, for the invoice list banner. */
export async function getUnchasedImports(companyId: string) {
  const db = getDb();
  const open = await db
    .select({
      id: invoices.id,
      grossPence: invoices.grossPence,
      clientEmail: clients.email,
    })
    .from(invoices)
    .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
    .where(
      and(
        eq(invoices.companyId, companyId),
        eq(invoices.source, "import"),
        eq(invoices.status, "sent"),
        eq(invoices.chaseEnabled, false),
      ),
    );
  if (open.length === 0) return { count: 0, totalFormatted: formatGBP(0), withoutEmail: 0 };

  const ids = open.map((i) => i.id);
  const paidRows = await db
    .select({
      invoiceId: payments.invoiceId,
      total: sum(payments.amountPence).mapWith(Number),
    })
    .from(payments)
    .where(
      and(
        inArray(payments.invoiceId, ids),
        rowOfCompany(payments.invoiceId, invoices, companyId),
      ),
    )
    .groupBy(payments.invoiceId);
  const paid = new Map(paidRows.map((r) => [r.invoiceId, r.total ?? 0]));
  const credits = await creditAdjustmentsByInvoice(db, companyId, ids);

  const owed = open
    .map((inv) => ({
      ...inv,
      balancePence: invoiceAmountDue(settlementPence(inv, paid.get(inv.id) ?? 0, credits.get(inv.id))),
    }))
    .filter((inv) => inv.balancePence > 0);
  return {
    count: owed.length,
    totalFormatted: formatGBP(owed.reduce((acc, inv) => acc + inv.balancePence, 0)),
    withoutEmail: owed.filter((inv) => !inv.clientEmail).length,
  };
}

/** Count open invoices with an outstanding balance past due date. */
export async function countOverdueInvoices(
  companyId: string,
  options: { chasableOnly?: boolean } = {},
): Promise<number> {
  const db = getDb();
  const today = todayIsoDate();

  const open = await db
    .select({
      id: invoices.id,
      status: invoices.status,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        ne(invoices.status, "draft"),
        ne(invoices.status, "void"),
        ne(invoices.status, "paid"),
        options.chasableOnly ? eq(invoices.chaseEnabled, true) : undefined,
      ),
    );

  if (open.length === 0) return 0;

  const ids = open.map((i) => i.id);
  const paidByInvoice = await db
    .select({
      invoiceId: payments.invoiceId,
      total: sum(payments.amountPence).mapWith(Number),
    })
    .from(payments)
    .where(
      and(
        inArray(payments.invoiceId, ids),
        rowOfCompany(payments.invoiceId, invoices, companyId),
      ),
    )
    .groupBy(payments.invoiceId);

  const paidMap = new Map(paidByInvoice.map((r) => [r.invoiceId, r.total ?? 0]));
  const credits = await creditAdjustmentsByInvoice(db, companyId, ids);

  let count = 0;
  for (const inv of open) {
    const balance = invoiceAmountDue(settlementPence(inv, paidMap.get(inv.id) ?? 0, credits.get(inv.id)));
    if (balance === 0) continue;
    const eff = effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today);
    if (eff === "overdue") count += 1;
  }

  return count;
}

/**
 * The invoices page's key figures: how much clients still owe on sent
 * invoices, and how much of that is past its due date, in sterling after
 * payments and credit notes. Ignores the list's filters.
 */
export async function getInvoiceStanding(companyId: string, scope: RecordScope = "all") {
  const db = getDb();
  const today = todayIsoDate();

  const open = await db
    .select({
      id: invoices.id,
      status: invoices.status,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        scope === "pack" ? invoiceInPack : undefined,
        ne(invoices.status, "draft"),
        ne(invoices.status, "void"),
        ne(invoices.status, "paid"),
      ),
    );

  const standing = { outstandingCount: 0, outstandingPence: 0, overdueCount: 0, overduePence: 0 };
  if (open.length > 0) {
    const ids = open.map((i) => i.id);
    const paidByInvoice = await db
      .select({
        invoiceId: payments.invoiceId,
        total: sum(payments.amountPence).mapWith(Number),
      })
      .from(payments)
      .where(
        and(
          inArray(payments.invoiceId, ids),
          rowOfCompany(payments.invoiceId, invoices, companyId),
        ),
      )
      .groupBy(payments.invoiceId);
    const paidMap = new Map(paidByInvoice.map((r) => [r.invoiceId, r.total ?? 0]));
    const credits = await creditAdjustmentsByInvoice(db, companyId, ids);

    for (const inv of open) {
      const balance = invoiceAmountDue(
        settlementPence(inv, paidMap.get(inv.id) ?? 0, credits.get(inv.id)),
      );
      if (balance === 0) continue;
      standing.outstandingCount += 1;
      standing.outstandingPence += balance;
      if (effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today) === "overdue") {
        standing.overdueCount += 1;
        standing.overduePence += balance;
      }
    }
  }

  return {
    ...standing,
    outstandingFormatted: formatGBP(standing.outstandingPence),
    overdueFormatted: formatGBP(standing.overduePence),
  };
}

export type OverdueInvoiceRow = {
  id: string;
  number: string;
  clientName: string;
  dueDate: string | null;
  balanceFormatted: string;
  balancePence: number;
};

/** Open overdue invoices by balance descending. */
export async function listOverdueInvoices(
  companyId: string,
  limit = 5,
  options: { chasableOnly?: boolean } = {},
): Promise<OverdueInvoiceRow[]> {
  const db = getDb();
  const today = todayIsoDate();

  const open = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      dueDate: invoices.dueDate,
      grossPence: invoices.grossPence,
      clientName: clientDisplayNameSql.as("client_name"),
    })
    .from(invoices)
    .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
    .where(
      and(
        eq(invoices.companyId, companyId),
        ne(invoices.status, "draft"),
        ne(invoices.status, "void"),
        ne(invoices.status, "paid"),
        options.chasableOnly ? eq(invoices.chaseEnabled, true) : undefined,
      ),
    );

  if (open.length === 0) return [];

  const ids = open.map((i) => i.id);
  const paidByInvoice = await db
    .select({
      invoiceId: payments.invoiceId,
      total: sum(payments.amountPence).mapWith(Number),
    })
    .from(payments)
    .where(
      and(
        inArray(payments.invoiceId, ids),
        rowOfCompany(payments.invoiceId, invoices, companyId),
      ),
    )
    .groupBy(payments.invoiceId);

  const paidMap = new Map(paidByInvoice.map((r) => [r.invoiceId, r.total ?? 0]));
  const credits = await creditAdjustmentsByInvoice(db, companyId, ids);

  return open
    .map((inv) => {
      const balancePence = invoiceAmountDue(settlementPence(inv, paidMap.get(inv.id) ?? 0, credits.get(inv.id)));
      const eff = effectiveStatus(inv.status as InvoiceStatus, inv.dueDate, today);
      return {
        id: inv.id,
        number: inv.number,
        clientName: inv.clientName,
        dueDate: inv.dueDate,
        balancePence,
        balanceFormatted: formatGBP(balancePence),
        effectiveStatus: eff,
      };
    })
    .filter((row) => row.balancePence > 0 && row.effectiveStatus === "overdue")
    .sort((a, b) => b.balancePence - a.balancePence)
    .slice(0, limit)
    .map(({ id, number, clientName, dueDate, balancePence, balanceFormatted }) => ({
      id,
      number,
      clientName,
      dueDate,
      balancePence,
      balanceFormatted,
    }));
}
