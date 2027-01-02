import "server-only";
import { expenseInPack, type RecordScope } from "@/lib/accountant/record-scope";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql, sum, type AnyColumn, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import {
  clients,
  expenseLabels,
  expenseReceipts,
  expenses,
  reconciliationMatches,
  users,
} from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { clientDisplayNameSql } from "@/lib/clients/sql";
import { formatExpenseAmount, formatGBP } from "@/lib/money";
import type { ExpenseStatus } from "@/lib/expenses/categories";
import type { ExpenseSortColumn } from "@/lib/expenses/list-sort";
import type { TableSort } from "@/lib/table-sort";
import { type ListPaging, type Paged, fetchPage } from "@/lib/list-paging";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { parseRefSearch } from "@/lib/references";
import { labelsForExpenses } from "@/lib/labels/queries";
import {
  matchDuplicates,
  type DuplicateCandidate,
  type PossibleDuplicate,
} from "@/lib/expenses/duplicates";

export interface ExpenseFilters {
  /** Matches description, client name or the EXP reference ("EXP-0197" or "197"). */
  q?: string;
  from?: string;
  to?: string;
  category?: string;
  paidByUserId?: string;
  billable?: "true" | "false" | "";
  status?: string;
  /** Matches expenses carrying any of these labels. */
  labels?: string[];
  sort?: TableSort<ExpenseSortColumn>;
  scope?: RecordScope;
}

export async function listFounders(companyId: string) {
  const db = getDb();
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(
      and(
        eq(users.companyId, companyId),
        sql`${users.role} in ('admin', 'user')`,
      ),
    )
    .orderBy(users.name);
}

/**
 * ORDER BY for the expenses table. Newest-first breaks ties, then id. Status
 * sorts in workflow order (pending review first), not alphabetically.
 */
function expenseListOrderBy(
  sort: TableSort<ExpenseSortColumn> = { sort: "date", dir: "desc" },
  joined: { paidBy: AnyColumn; createdBy: SQL },
): SQL[] {
  const by = (expr: SQL | AnyColumn) =>
    sort.dir === "asc" ? sql`${expr} asc nulls last` : sql`${expr} desc nulls last`;
  const tiebreak = [desc(expenses.spentAt), desc(expenses.createdAt), desc(expenses.id)];
  switch (sort.sort) {
    case "description":
      return [by(sql`lower(${expenses.description})`), ...tiebreak];
    case "category":
      return [by(expenses.category), ...tiebreak];
    case "paidBy":
      return [by(sql`lower(${joined.paidBy})`), ...tiebreak];
    case "createdBy":
      return [by(sql`lower(${joined.createdBy})`), ...tiebreak];
    case "status":
      // Explicit order: 'pending' was appended to the enum, so its own order is wrong.
      return [
        by(sql`case ${expenses.status}
          when 'pending' then 0 when 'recorded' then 1 when 'reimbursable' then 2
          when 'reimbursed' then 3 when 'company_paid' then 4 when 'in_opening_balance' then 5 when 'disallowed' then 6 end`),
        ...tiebreak,
      ];
    case "amount":
      return [by(expenses.amountPence), ...tiebreak];
    case "date":
      // Undated expenses keep their current place at the top of newest-first.
      return sort.dir === "asc"
        ? [asc(expenses.spentAt), asc(expenses.createdAt), asc(expenses.id)]
        : tiebreak;
  }
}

/** WHERE for the expenses list. Search needs the clients join from `expenseClientJoin`. */
function expenseListConditions(companyId: string, filters: ExpenseFilters): SQL[] {
  const conditions: SQL[] = [eq(expenses.companyId, companyId)];
  if (filters.scope === "pack") conditions.push(expenseInPack);
  const pattern = filters.q ? bankSearchPattern(filters.q) : null;
  if (pattern) {
    const refNumber = parseRefSearch(filters.q ?? "", "EXP");
    const search = or(
      ilike(expenses.description, pattern),
      ilike(clientDisplayNameSql, pattern),
      refNumber === null ? undefined : eq(expenses.refNumber, refNumber),
    );
    if (search) conditions.push(search);
  }
  if (filters.from) conditions.push(gte(expenses.spentAt, filters.from));
  if (filters.to) conditions.push(lte(expenses.spentAt, filters.to));
  if (filters.category) conditions.push(eq(expenses.category, filters.category));
  if (filters.paidByUserId) {
    conditions.push(eq(expenses.paidByUserId, filters.paidByUserId));
  }
  if (filters.billable === "true") conditions.push(eq(expenses.billable, true));
  if (filters.billable === "false") conditions.push(eq(expenses.billable, false));
  if (filters.status) {
    conditions.push(eq(expenses.status, filters.status as ExpenseStatus));
  }
  if (filters.labels?.length) {
    conditions.push(sql`exists (
      select 1 from ${expenseLabels}
      where ${expenseLabels.expenseId} = ${expenses.id}
        and ${inArray(expenseLabels.labelId, filters.labels)}
    )`);
  }
  return conditions;
}

/** Pass `page` to fetch a window of rows without a total (the mobile app). */
export async function listExpenses(
  companyId: string,
  filters: ExpenseFilters = {},
  page?: { limit: number; offset: number },
) {
  const db = getDb();
  const paidBy = alias(users, "paid_by");
  const createdBy = alias(users, "created_by");
  const submittedBy = alias(users, "submitted_by");
  const conditions = expenseListConditions(companyId, filters);

  const query = db
    .select({
      id: expenses.id,
      refNumber: expenses.refNumber,
      description: expenses.description,
      category: expenses.category,
      spentAt: expenses.spentAt,
      amountPence: expenses.amountPence,
      detectedCurrency: expenses.detectedCurrency,
      originalAmountMinor: expenses.originalAmountMinor,
      vatRate: expenses.vatRate,
      taxCode: expenses.taxCode,
      vatPence: expenses.vatPence,
      vatPenceSource: expenses.vatPenceSource,
      status: expenses.status,
      billable: expenses.billable,
      source: expenses.source,
      externalSenderEmail: expenses.externalSenderEmail,
      notes: expenses.notes,
      noteSharedWithAccountant: expenses.noteSharedWithAccountant,
      createdAt: expenses.createdAt,
      paidByName: paidBy.name,
      createdByName: createdBy.name,
      createdByEmail: createdBy.email,
      submittedByName: submittedBy.name,
      submittedByEmail: submittedBy.email,
      clientName: clientDisplayNameSql.as("client_name"),
      bankLinked: sql<boolean>`exists (
        select 1 from ${reconciliationMatches}
        where ${reconciliationMatches.expenseId} = ${expenses.id}
          and ${reconciliationMatches.confirmed}
      )`.mapWith(Boolean),
    })
    .from(expenses)
    .leftJoin(paidBy, eq(expenses.paidByUserId, paidBy.id))
    .leftJoin(createdBy, eq(expenses.createdByUserId, createdBy.id))
    .leftJoin(submittedBy, eq(expenses.submittedByUserId, submittedBy.id))
    .leftJoin(clients, and(eq(expenses.clientId, clients.id), eq(clients.companyId, companyId)))
    .where(and(...conditions))
    .orderBy(
      ...expenseListOrderBy(filters.sort, {
        paidBy: paidBy.name,
        createdBy: sql`coalesce(${createdBy.name}, ${createdBy.email}, ${submittedBy.name}, ${submittedBy.email})`,
      }),
    );
  const rows = page ? await query.limit(page.limit).offset(page.offset) : await query;

  const labelsByExpense = await labelsForExpenses(companyId, rows.map((r) => r.id));

  return rows.map((r) => {
    const createdByDisplay =
      r.createdByName ||
      r.createdByEmail ||
      r.submittedByName ||
      r.submittedByEmail ||
      null;
    return {
      id: r.id,
      refNumber: r.refNumber,
      description: r.description,
      category: r.category,
      spentAt: r.spentAt,
      amountPence: r.amountPence,
      detectedCurrency: r.detectedCurrency,
      originalAmountMinor: r.originalAmountMinor,
      vatRate: r.vatRate,
      taxCode: r.taxCode,
      vatPence: r.vatPence,
      vatPenceSource: r.vatPenceSource,
      status: r.status,
      billable: r.billable,
      source: r.source,
      externalSenderEmail: r.externalSenderEmail,
      notes: r.notes,
      noteSharedWithAccountant: r.noteSharedWithAccountant,
      labels: labelsByExpense.get(r.id) ?? [],
      createdAt: r.createdAt,
      paidByName: r.paidByName,
      createdByName: createdByDisplay,
      clientName: r.clientName,
      /** Confirmed against a bank transaction. */
      bankLinked: r.bankLinked,
      amountFormatted: formatExpenseAmount(r),
    };
  });
}

/**
 * One page of the expenses list for the web, with the count and the sterling
 * total of every expense the filters match, across all pages. Claims marked as
 * not allowed are listed but left out of the total, unless the list is only those.
 */
export async function listExpensePage(
  companyId: string,
  filters: ExpenseFilters & ListPaging,
): Promise<
  Paged<Awaited<ReturnType<typeof listExpenses>>[number]> & {
    amountPence: number;
    amountFormatted: string;
  }
> {
  const db = getDb();
  let amountPence = 0;
  const page = await fetchPage(
    filters,
    async () => {
      const [row] = await db
        .select({
          n: count(),
          amount: (filters.status === "disallowed"
            ? sum(expenses.amountPence)
            : sql`sum(${expenses.amountPence}) filter (where ${expenses.status} <> 'disallowed')`
          ).mapWith(Number),
        })
        .from(expenses)
        .leftJoin(clients, and(eq(expenses.clientId, clients.id), eq(clients.companyId, companyId)))
        .where(and(...expenseListConditions(companyId, filters)));
      amountPence = row?.amount ?? 0;
      return row?.n ?? 0;
    },
    (window) => listExpenses(companyId, filters, window),
  );
  return { ...page, amountPence, amountFormatted: formatGBP(amountPence) };
}

export async function getExpenseDetail(
  companyId: string,
  id: string,
  scope: RecordScope = "all",
) {
  const db = getDb();
  const submitter = alias(users, "submitter");
  const disallowedBy = alias(users, "disallowed_by");
  const rows = await db
    .select({
      expense: expenses,
      paidBy: users,
      client: clients,
      submitter,
      disallowedByName: sql<string | null>`coalesce(${disallowedBy.name}, ${disallowedBy.email})`,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.paidByUserId, users.id))
    .leftJoin(clients, and(eq(expenses.clientId, clients.id), eq(clients.companyId, expenses.companyId)))
    .leftJoin(submitter, eq(expenses.submittedByUserId, submitter.id))
    .leftJoin(disallowedBy, eq(expenses.disallowedByUserId, disallowedBy.id))
    .where(
      and(
        eq(expenses.id, id),
        eq(expenses.companyId, companyId),
        scope === "pack" ? expenseInPack : undefined,
      ),
    )
    .limit(1);

  if (!rows[0]) return null;

  const receipts = await db
    .select()
    .from(expenseReceipts)
    .where(
      and(
        eq(expenseReceipts.expenseId, id),
        rowOfCompany(expenseReceipts.expenseId, expenses, companyId),
      ),
    )
    .orderBy(desc(expenseReceipts.uploadedAt));

  const e = rows[0].expense;
  return {
    expense: {
      ...e,
      amountFormatted: formatExpenseAmount(e),
    },
    paidBy: rows[0].paidBy,
    client: rows[0].client,
    submitter: rows[0].submitter,
    /** Who marked it as not allowed, while it is. */
    disallowedByName: rows[0].disallowedByName,
    receipts,
  };
}

export async function getReimbursableSummary(
  companyId: string,
  paidByUserId?: string,
) {
  const db = getDb();
  const conditions = [
    eq(expenses.companyId, companyId),
    eq(expenses.status, "reimbursable" as ExpenseStatus),
  ];
  if (paidByUserId) {
    conditions.push(eq(expenses.paidByUserId, paidByUserId));
  }
  const [row] = await db
    .select({
      count: count(),
      total: sum(expenses.amountPence).mapWith(Number),
    })
    .from(expenses)
    .where(and(...conditions));

  return {
    count: row?.count ?? 0,
    totalPence: row?.total ?? 0,
    totalFormatted: formatGBP(row?.total ?? 0),
  };
}

export async function listReimbursableExpenses(
  companyId: string,
  payeeUserId?: string,
) {
  const db = getDb();
  const conditions = [
    eq(expenses.companyId, companyId),
    eq(expenses.status, "reimbursable" as ExpenseStatus),
  ];
  if (payeeUserId) {
    conditions.push(eq(expenses.paidByUserId, payeeUserId));
  }
  return db
    .select()
    .from(expenses)
    .where(and(...conditions))
    .orderBy(desc(expenses.spentAt));
}

/**
 * Cheap change marker for expenses that arrived by email. The expenses list
 * polls this and refreshes when it changes, so new email submissions appear
 * without a manual reload.
 */
export async function getEmailExpensesFingerprint(companyId: string): Promise<string> {
  const db = getDb();
  const [row] = await db
    .select({
      total: count(),
      latest: sql<string | null>`max(${expenses.createdAt})::text`,
    })
    .from(expenses)
    .where(and(eq(expenses.companyId, companyId), eq(expenses.source, "email")));
  return `${row?.total ?? 0}:${row?.latest ?? ""}`;
}

/** An expense with its receipt fingerprints, one row per receipt grouped back up. */
function groupReceiptRows(
  rows: (Omit<DuplicateCandidate, "receiptHashes"> & { receiptHash: string | null })[],
): DuplicateCandidate[] {
  const byId = new Map<string, DuplicateCandidate>();
  for (const { receiptHash, ...row } of rows) {
    const entry = byId.get(row.id) ?? { ...row, receiptHashes: [] };
    if (receiptHash) entry.receiptHashes.push(receiptHash);
    byId.set(row.id, entry);
  }
  return [...byId.values()];
}

/**
 * Emailed expenses still pending review, among `expenseIds`, that look like
 * another expense in the company: the same receipt file, or the same amount
 * on the same day. Worked out on read, so it follows edits and deletes.
 */
export async function findPossibleDuplicates(
  companyId: string,
  expenseIds: string[],
): Promise<Map<string, PossibleDuplicate[]>> {
  if (!expenseIds.length) return new Map();
  const db = getDb();
  const columns = {
    id: expenses.id,
    description: expenses.description,
    spentAt: expenses.spentAt,
    amountPence: expenses.amountPence,
    detectedCurrency: expenses.detectedCurrency,
    originalAmountMinor: expenses.originalAmountMinor,
    createdAt: expenses.createdAt,
    receiptHash: expenseReceipts.contentSha256,
  };

  const targets = groupReceiptRows(
    await db
      .select(columns)
      .from(expenses)
      .leftJoin(expenseReceipts, eq(expenseReceipts.expenseId, expenses.id))
      .where(
        and(
          eq(expenses.companyId, companyId),
          inArray(expenses.id, expenseIds),
          eq(expenses.source, "email"),
          eq(expenses.status, "pending"),
        ),
      ),
  );
  const dates = [...new Set(targets.flatMap((t) => (t.spentAt ? [t.spentAt] : [])))];
  const hashes = [...new Set(targets.flatMap((t) => t.receiptHashes))];
  if (!dates.length && !hashes.length) return new Map();

  // Any expense on the same day, or holding the same receipt; matched exactly below.
  const sameDayOrReceipt = or(
    dates.length ? inArray(expenses.spentAt, dates) : undefined,
    hashes.length
      ? sql`exists (
          select 1 from ${expenseReceipts}
          where ${expenseReceipts.expenseId} = ${expenses.id}
            and ${inArray(expenseReceipts.contentSha256, hashes)}
        )`
      : undefined,
  );
  const candidates = groupReceiptRows(
    await db
      .select(columns)
      .from(expenses)
      .leftJoin(expenseReceipts, eq(expenseReceipts.expenseId, expenses.id))
      .where(and(eq(expenses.companyId, companyId), sameDayOrReceipt)),
  );

  return matchDuplicates(targets, candidates);
}
