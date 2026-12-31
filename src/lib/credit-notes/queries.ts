import "server-only";
import { and, asc, count, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { getDb } from "@/db";
import { clients, creditNoteLineItems, creditNotes, invoices } from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import { creditNoteInPack, type RecordScope } from "@/lib/accountant/record-scope";
import { type ListPaging, fetchPage } from "@/lib/list-paging";
import { formatDocumentAmount, formatGBP, formatMoney } from "@/lib/money";
import { isForeignDocumentCurrency } from "@/lib/currency";
import type { CreditNoteStatus } from "@/lib/credit-notes/status";
import { sortExpr, sortNumbered, sortRank, sortText } from "@/lib/sql-paging";
import type { TableSort } from "@/lib/table-sort";

export type CreditNoteSortColumn =
  | "created"
  | "number"
  | "client"
  | "invoice"
  | "status"
  | "issued"
  | "total";

function creditNoteListOrderBy({ sort, dir }: TableSort<CreditNoteSortColumn>): SQL[] {
  const by = sortExpr(dir);
  const tiebreak = [desc(creditNotes.createdAt), desc(creditNotes.id)];
  switch (sort) {
    case "number":
      return [...sortNumbered(dir, creditNotes.number), ...tiebreak];
    case "client":
      return [by(sortText(clientDisplayNameSql)), ...tiebreak];
    case "invoice":
      return [...sortNumbered(dir, invoices.number), ...tiebreak];
    case "status":
      return [by(sortRank(creditNotes.status, ["issued", "void"])), ...tiebreak];
    case "issued":
      return [by(creditNotes.issueDate), ...tiebreak];
    case "total":
      return [by(creditNotes.grossPence), ...tiebreak];
    case "created":
      return dir === "asc" ? [asc(creditNotes.createdAt), asc(creditNotes.id)] : tiebreak;
  }
}

/** One page of the credit notes list, sorted in the database. */
export async function listCreditNotePage(
  companyId: string,
  options: {
    scope?: RecordScope;
    status?: CreditNoteStatus;
    /** Matches the credit note number, its invoice's number or the client name. */
    q?: string;
  } & TableSort<CreditNoteSortColumn> &
    ListPaging,
) {
  const db = getDb();
  const pattern = options.q ? bankSearchPattern(options.q) : null;
  const where = and(
    eq(creditNotes.companyId, companyId),
    options.scope === "pack" ? creditNoteInPack : undefined,
    options.status ? eq(creditNotes.status, options.status) : undefined,
    pattern
      ? or(
          ilike(creditNotes.number, pattern),
          ilike(invoices.number, pattern),
          ilike(clientDisplayNameSql, pattern),
        )
      : undefined,
  );
  const invoiceJoin = and(eq(creditNotes.invoiceId, invoices.id), eq(invoices.companyId, companyId));
  const clientJoin = and(eq(creditNotes.clientId, clients.id), eq(clients.companyId, companyId));
  let totalPence = 0;
  let voidCount = 0;
  const page = await fetchPage(
    options,
    async () => {
      const [row] = await db
        .select({
          n: count(),
          // Void credit notes are listed but credit nothing, so the total leaves them out.
          total: sql<number>`coalesce(sum(${creditNotes.grossPence}) filter (where ${creditNotes.status} <> 'void'), 0)`.mapWith(Number),
          void: sql<number>`count(*) filter (where ${creditNotes.status} = 'void')`.mapWith(Number),
        })
        .from(creditNotes)
        .innerJoin(invoices, invoiceJoin)
        .innerJoin(clients, clientJoin)
        .where(where);
      totalPence = row?.total ?? 0;
      voidCount = row?.void ?? 0;
      return row?.n ?? 0;
    },
    ({ limit, offset }) =>
      db
        .select({
          id: creditNotes.id,
          number: creditNotes.number,
          status: creditNotes.status,
          issueDate: creditNotes.issueDate,
          grossPence: creditNotes.grossPence,
          grossMinor: creditNotes.grossMinor,
          // Credit notes are in their invoice's currency.
          currency: invoices.currency,
          invoiceId: creditNotes.invoiceId,
          invoiceNumber: invoices.number,
          clientName: clientDisplayNameSql.as("client_name"),
        })
        .from(creditNotes)
        .innerJoin(invoices, invoiceJoin)
        .innerJoin(clients, clientJoin)
        .where(where)
        .orderBy(...creditNoteListOrderBy(options))
        .limit(limit)
        .offset(offset),
  );
  return {
    ...page,
    rows: page.rows.map((r) => ({
      ...r,
      status: r.status as CreditNoteStatus,
      grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
    })),
    /** Sterling gross of every credit note listed, across all pages, voids left out. */
    totalPence,
    totalFormatted: formatGBP(totalPence),
    /** How many listed credit notes are void, and so not in the total. */
    voidCount,
  };
}

export async function getCreditNoteDetail(
  companyId: string,
  id: string,
  scope: RecordScope = "all",
) {
  const db = getDb();
  const rows = await db
    .select({ creditNote: creditNotes, invoice: invoices, client: clients })
    .from(creditNotes)
    .innerJoin(invoices, and(eq(creditNotes.invoiceId, invoices.id), eq(invoices.companyId, creditNotes.companyId)))
    .innerJoin(clients, and(eq(creditNotes.clientId, clients.id), eq(clients.companyId, creditNotes.companyId)))
    .where(
      and(
        eq(creditNotes.id, id),
        eq(creditNotes.companyId, companyId),
        scope === "pack" ? creditNoteInPack : undefined,
      ),
    )
    .limit(1);
  if (!rows[0]) return null;

  const lines = await db
    .select()
    .from(creditNoteLineItems)
    .where(
      and(
        eq(creditNoteLineItems.creditNoteId, id),
        rowOfCompany(creditNoteLineItems.creditNoteId, creditNotes, companyId),
      ),
    )
    .orderBy(creditNoteLineItems.position);

  const { creditNote, invoice, client } = rows[0];
  // In the invoice's currency, converted to sterling at the invoice's rate.
  const money = (minor: number) => formatMoney(minor, invoice.currency);
  const foreign = isForeignDocumentCurrency(invoice.currency);
  return {
    creditNote: {
      ...creditNote,
      status: creditNote.status as CreditNoteStatus,
      currency: invoice.currency,
      fxRate: invoice.fxRate,
      fxRateDate: invoice.fxRateDate,
      fxRateSource: invoice.fxRateSource,
      netFormatted: money(creditNote.netMinor),
      vatFormatted: money(creditNote.vatMinor),
      grossFormatted: money(creditNote.grossMinor),
      grossSterlingFormatted: formatGBP(creditNote.grossPence),
      refundedFormatted: foreign
        ? formatDocumentAmount(creditNote.refundedMinor, creditNote.refundedPence, invoice.currency)
        : money(creditNote.refundedMinor),
    },
    invoice: {
      id: invoice.id,
      number: invoice.number,
      grossPence: invoice.grossPence,
      currency: invoice.currency,
    },
    client,
    lines,
  };
}
