import "server-only";
import { and, asc, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { getDb } from "@/db";
import { clients, quoteLineItems, quotePaymentMilestones, quoteVersions, quotes, users } from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import { type ListPaging, fetchPage } from "@/lib/list-paging";
import { formatDocumentAmount, formatMoney } from "@/lib/money";
import {
  formatQuoteReference,
  formatQuoteVersion,
  isQuoteStatus,
  QUOTE_STATUSES,
  type QuoteVersionLine,
} from "@/lib/quotes/status";
import { sortExpr, sortNumbered, sortRank, sortText } from "@/lib/sql-paging";
import type { TableSort } from "@/lib/table-sort";
import {
  insertQuoteVersion,
  linesToSnapshot,
  snapshotCurrencyColumns,
  type QuoteSnapshot,
} from "@/lib/quotes/versions";

export type QuoteListFilters = {
  status?: string;
  clientId?: string;
};

export function quoteFilterConditions(
  companyId: string,
  filters: QuoteListFilters,
): SQL[] {
  const conditions: SQL[] = [eq(quotes.companyId, companyId)];
  if (filters.status && isQuoteStatus(filters.status)) {
    conditions.push(eq(quotes.status, filters.status));
  }
  if (filters.clientId) {
    conditions.push(eq(quotes.clientId, filters.clientId));
  }
  return conditions;
}

export async function listQuotes(companyId: string, filters: QuoteListFilters = {}) {
  const db = getDb();
  const conditions = quoteFilterConditions(companyId, filters);
  const where = and(...conditions);

  const rows = await db
    .select({
      id: quotes.id,
      number: quotes.number,
      version: quotes.version,
      status: quotes.status,
      issueDate: quotes.issueDate,
      grossPence: quotes.grossPence,
      grossMinor: quotes.grossMinor,
      currency: quotes.currency,
      clientName: clientDisplayNameSql.as("client_name"),
    })
    .from(quotes)
    .innerJoin(clients, and(eq(quotes.clientId, clients.id), eq(clients.companyId, quotes.companyId)))
    .where(where)
    .orderBy(desc(quotes.createdAt));

  return rows.map((r) => ({
    ...r,
    grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
    versionLabel: formatQuoteVersion(r.version),
  }));
}

export type QuoteSortColumn = "created" | "number" | "version" | "client" | "status" | "total";

function quoteListOrderBy({ sort, dir }: TableSort<QuoteSortColumn>): SQL[] {
  const by = sortExpr(dir);
  const tiebreak = [desc(quotes.createdAt), desc(quotes.id)];
  switch (sort) {
    case "number":
      return [...sortNumbered(dir, quotes.number), ...tiebreak];
    case "version":
      return [by(quotes.version), ...tiebreak];
    case "client":
      return [by(sortText(clientDisplayNameSql)), ...tiebreak];
    case "status":
      return [by(sortRank(quotes.status, QUOTE_STATUSES)), ...tiebreak];
    case "total":
      return [by(quotes.grossPence), ...tiebreak];
    case "created":
      return dir === "asc" ? [asc(quotes.createdAt), asc(quotes.id)] : tiebreak;
  }
}

/** One page of the quotes list, filtered and sorted in the database. */
export async function listQuotePage(
  companyId: string,
  filters: QuoteListFilters & {
    /** Matches the quote number or client name. */
    q?: string;
  } & TableSort<QuoteSortColumn> &
    ListPaging,
) {
  const db = getDb();
  const pattern = filters.q ? bankSearchPattern(filters.q) : null;
  const where = and(
    ...quoteFilterConditions(companyId, filters),
    pattern ? or(ilike(quotes.number, pattern), ilike(clientDisplayNameSql, pattern)) : undefined,
  );
  const clientJoin = and(eq(quotes.clientId, clients.id), eq(clients.companyId, companyId));
  const page = await fetchPage(
    filters,
    async () =>
      (await db.select({ n: count() }).from(quotes).innerJoin(clients, clientJoin).where(where))[0]
        ?.n ?? 0,
    ({ limit, offset }) =>
      db
        .select({
          id: quotes.id,
          number: quotes.number,
          version: quotes.version,
          status: quotes.status,
          issueDate: quotes.issueDate,
          grossPence: quotes.grossPence,
          grossMinor: quotes.grossMinor,
          currency: quotes.currency,
          clientName: clientDisplayNameSql.as("client_name"),
        })
        .from(quotes)
        .innerJoin(clients, clientJoin)
        .where(where)
        .orderBy(...quoteListOrderBy(filters))
        .limit(limit)
        .offset(offset),
  );
  return {
    ...page,
    rows: page.rows.map((r) => ({
      ...r,
      grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
      versionLabel: formatQuoteVersion(r.version),
    })),
  };
}

export async function getQuoteDetail(companyId: string, id: string) {
  const db = getDb();
  const rows = await db
    .select({ quote: quotes, client: clients })
    .from(quotes)
    .innerJoin(clients, and(eq(quotes.clientId, clients.id), eq(clients.companyId, quotes.companyId)))
    .where(and(eq(quotes.id, id), eq(quotes.companyId, companyId)))
    .limit(1);
  if (!rows[0]) return null;

  const lines = await db
    .select()
    .from(quoteLineItems)
    .where(
      and(
        eq(quoteLineItems.quoteId, id),
        rowOfCompany(quoteLineItems.quoteId, quotes, companyId),
      ),
    )
    .orderBy(quoteLineItems.position);

  const milestones = await db
    .select()
    .from(quotePaymentMilestones)
    .where(
      and(
        eq(quotePaymentMilestones.quoteId, id),
        rowOfCompany(quotePaymentMilestones.quoteId, quotes, companyId),
      ),
    )
    .orderBy(quotePaymentMilestones.position);

  const quote = rows[0].quote;
  return {
    quote: {
      ...quote,
      grossFormatted: formatMoney(quote.grossMinor, quote.currency),
      versionLabel: formatQuoteVersion(quote.version),
      reference: formatQuoteReference(quote.number, quote.version),
    },
    client: rows[0].client,
    lines,
    milestones,
  };
}

export async function listQuoteVersionHistory(companyId: string, quoteId: string) {
  const db = getDb();
  const detail = await getQuoteDetail(companyId, quoteId);
  if (!detail) return null;

  let rows = await db
    .select({
      version: quoteVersions.version,
      source: quoteVersions.source,
      grossPence: quoteVersions.grossPence,
      grossMinor: quoteVersions.grossMinor,
      currency: quoteVersions.currency,
      createdAt: quoteVersions.createdAt,
      rolledBackFromVersion: quoteVersions.rolledBackFromVersion,
      actorName: users.name,
    })
    .from(quoteVersions)
    .leftJoin(users, eq(quoteVersions.createdByUserId, users.id))
    .where(
      and(
        eq(quoteVersions.quoteId, quoteId),
        rowOfCompany(quoteVersions.quoteId, quotes, companyId),
      ),
    )
    .orderBy(desc(quoteVersions.version));

  if (rows.length === 0) {
    await db.transaction(async (tx) => {
      await insertQuoteVersion(tx, {
        quoteId,
        version: detail.quote.version,
        snapshot: {
          clientId: detail.quote.clientId,
          issueDate: detail.quote.issueDate,
          validUntil: detail.quote.validUntil,
          notes: detail.quote.notes,
          ...snapshotCurrencyColumns({
            ...detail.quote,
            fxRateSource: detail.quote.fxRateSource as QuoteSnapshot["fxRateSource"],
          }),
          lines: linesToSnapshot(detail.lines),
        },
        source: "create",
        createdByUserId: detail.quote.createdByUserId,
      });
    });
    rows = await db
      .select({
        version: quoteVersions.version,
        source: quoteVersions.source,
        grossPence: quoteVersions.grossPence,
        grossMinor: quoteVersions.grossMinor,
        currency: quoteVersions.currency,
        createdAt: quoteVersions.createdAt,
        rolledBackFromVersion: quoteVersions.rolledBackFromVersion,
        actorName: users.name,
      })
      .from(quoteVersions)
      .leftJoin(users, eq(quoteVersions.createdByUserId, users.id))
      .where(
        and(
          eq(quoteVersions.quoteId, quoteId),
          rowOfCompany(quoteVersions.quoteId, quotes, companyId),
        ),
      )
      .orderBy(desc(quoteVersions.version));
  }

  return rows.map((r) => ({
    ...r,
    grossFormatted: formatDocumentAmount(r.grossMinor, r.grossPence, r.currency),
    versionLabel: formatQuoteVersion(r.version),
    isCurrent: r.version === detail.quote.version,
  }));
}

export async function getQuoteVersionSnapshot(
  companyId: string,
  quoteId: string,
  version: number,
): Promise<QuoteSnapshot | null> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(quoteVersions)
    .where(
      and(
        eq(quoteVersions.quoteId, quoteId),
        eq(quoteVersions.version, version),
        rowOfCompany(quoteVersions.quoteId, quotes, companyId),
      ),
    )
    .limit(1);
  if (!row) return null;

  return {
    clientId: row.clientId,
    issueDate: row.issueDate,
    validUntil: row.validUntil,
    notes: row.notes,
    currency: row.currency,
    fxRate: row.fxRate,
    fxRateDate: row.fxRateDate,
    fxRateSource: row.fxRateSource as QuoteSnapshot["fxRateSource"],
    netMinor: row.netMinor,
    vatMinor: row.vatMinor,
    grossMinor: row.grossMinor,
    netPence: row.netPence,
    vatPence: row.vatPence,
    grossPence: row.grossPence,
    lines: row.lines as QuoteVersionLine[],
  };
}

export async function getQuoteVersionDetail(
  companyId: string,
  quoteId: string,
  version: number,
) {
  const detail = await getQuoteDetail(companyId, quoteId);
  if (!detail) return null;

  if (version === detail.quote.version) {
    return {
      ...detail,
      viewingVersion: version,
      isCurrent: true,
      currentVersion: detail.quote.version,
    };
  }

  const snapshot = await getQuoteVersionSnapshot(companyId, quoteId, version);
  if (!snapshot) return null;

  const db = getDb();
  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, snapshot.clientId), eq(clients.companyId, companyId)))
    .limit(1);
  if (!client) return null;

  return {
    quote: {
      id: detail.quote.id,
      number: detail.quote.number,
      version,
      status: detail.quote.status,
      issueDate: snapshot.issueDate,
      validUntil: snapshot.validUntil,
      notes: snapshot.notes,
      ...snapshotCurrencyColumns(snapshot),
      grossFormatted: formatMoney(snapshot.grossMinor, snapshot.currency),
      versionLabel: formatQuoteVersion(version),
      reference: formatQuoteReference(detail.quote.number, version),
      orderId: detail.quote.orderId,
    },
    client,
    lines: snapshot.lines.map((l, index) => ({
      id: `${quoteId}-v${version}-${index}`,
      description: l.description,
      quantity: l.quantity,
      unitPricePence: l.unitPricePence,
      vatRate: l.vatRate,
      discountPercent: l.discountPercent ?? 0,
      position: l.position,
    })),
    viewingVersion: version,
    isCurrent: false,
    currentVersion: detail.quote.version,
  };
}
