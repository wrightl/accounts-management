import "server-only";
import { and, asc, count, desc, eq, ilike, ne, or, sql, sum, type SQL } from "drizzle-orm";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { parseRefSearch } from "@/lib/references";
import { getDb } from "@/db";
import { reimbursementInPack, type RecordScope } from "@/lib/accountant/record-scope";
import {
  expenses,
  reimbursementItems,
  reimbursements,
  users,
} from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { type ListPaging, fetchPage } from "@/lib/list-paging";
import { formatExpenseAmount, formatGBP } from "@/lib/money";
import { sortExpr, sortRank, sortText } from "@/lib/sql-paging";
import type { TableSort } from "@/lib/table-sort";
import { findLocalUserId } from "@/lib/users";
import type { SessionUser } from "@/lib/auth";

/** Pending reimbursement run counts keyed by payee user id. */
export async function countPendingReimbursementsByPayee(
  companyId: string,
): Promise<Map<string, number>> {
  const db = getDb();
  const rows = await db
    .select({
      payeeUserId: reimbursements.payeeUserId,
      count: count().mapWith(Number),
    })
    .from(reimbursements)
    .where(
      and(
        eq(reimbursements.companyId, companyId),
        eq(reimbursements.status, "pending"),
      ),
    )
    .groupBy(reimbursements.payeeUserId);

  return new Map(rows.map((r) => [r.payeeUserId, r.count]));
}

export async function listReimbursements(companyId: string, scope: RecordScope = "all") {
  const db = getDb();
  const rows = await db
    .select({
      id: reimbursements.id,
      refNumber: reimbursements.refNumber,
      status: reimbursements.status,
      totalPence: reimbursements.totalPence,
      reference: reimbursements.reference,
      reimbursementDate: reimbursements.reimbursementDate,
      createdAt: reimbursements.createdAt,
      paidAt: reimbursements.paidAt,
      payeeName: users.name,
      payeeEmail: users.email,
      payeeUserId: reimbursements.payeeUserId,
    })
    .from(reimbursements)
    .innerJoin(users, eq(reimbursements.payeeUserId, users.id))
    .where(
      and(
        eq(reimbursements.companyId, companyId),
        scope === "pack" ? reimbursementInPack : undefined,
      ),
    )
    .orderBy(desc(reimbursements.createdAt));

  return rows.map((r) => ({
    ...r,
    totalFormatted: formatGBP(r.totalPence),
  }));
}

export type ReimbursementSortColumn =
  | "payee"
  | "status"
  | "reference"
  | "date"
  | "created"
  | "total";

function reimbursementListOrderBy({ sort, dir }: TableSort<ReimbursementSortColumn>): SQL[] {
  const by = sortExpr(dir);
  const tiebreak = [desc(reimbursements.createdAt), desc(reimbursements.id)];
  switch (sort) {
    case "payee":
      return [by(sortText(sql`coalesce(nullif(${users.name}, ''), ${users.email})`)), ...tiebreak];
    case "status":
      return [by(sortRank(reimbursements.status, ["pending", "paid"])), ...tiebreak];
    case "reference":
      return [by(sortText(reimbursements.reference)), ...tiebreak];
    case "date":
      return [by(reimbursements.reimbursementDate), ...tiebreak];
    case "total":
      return [by(reimbursements.totalPence), ...tiebreak];
    case "created":
      return dir === "asc"
        ? [asc(reimbursements.createdAt), asc(reimbursements.id)]
        : tiebreak;
  }
}

/** One page of reimbursement runs, filtered by status and sorted in the database. */
export async function listReimbursementPage(
  companyId: string,
  options: {
    scope?: RecordScope;
    status?: "pending" | "paid";
    /** Matches the REIMB reference ("REIMB-0012" or "12"), the typed reference or the payee. */
    q?: string;
  } & TableSort<ReimbursementSortColumn> &
    ListPaging,
) {
  const db = getDb();
  const pattern = options.q ? bankSearchPattern(options.q) : null;
  const refNumber = parseRefSearch(options.q ?? "", "REIMB");
  const where = and(
    eq(reimbursements.companyId, companyId),
    options.scope === "pack" ? reimbursementInPack : undefined,
    options.status ? eq(reimbursements.status, options.status) : undefined,
    pattern
      ? or(
          ilike(reimbursements.reference, pattern),
          ilike(users.name, pattern),
          ilike(users.email, pattern),
          refNumber === null ? undefined : eq(reimbursements.refNumber, refNumber),
        )
      : undefined,
  );
  // Users aren't tenant rows: someone can belong to several companies.
  const payeeJoin = eq(reimbursements.payeeUserId, users.id);
  let totalPence = 0;
  const page = await fetchPage(
    options,
    async () => {
      const [row] = await db
        .select({ n: count(), total: sum(reimbursements.totalPence).mapWith(Number) })
        .from(reimbursements)
        .innerJoin(users, payeeJoin)
        .where(where);
      totalPence = row?.total ?? 0;
      return row?.n ?? 0;
    },
    ({ limit, offset }) =>
      db
        .select({
          id: reimbursements.id,
          refNumber: reimbursements.refNumber,
          status: reimbursements.status,
          totalPence: reimbursements.totalPence,
          reference: reimbursements.reference,
          reimbursementDate: reimbursements.reimbursementDate,
          createdAt: reimbursements.createdAt,
          paidAt: reimbursements.paidAt,
          payeeName: users.name,
          payeeEmail: users.email,
        })
        .from(reimbursements)
        .innerJoin(users, payeeJoin)
        .where(where)
        .orderBy(...reimbursementListOrderBy(options))
        .limit(limit)
        .offset(offset),
  );
  return {
    ...page,
    rows: page.rows.map((r) => ({ ...r, totalFormatted: formatGBP(r.totalPence) })),
    /** Every run the filters match, across all pages. */
    totalPence,
    totalFormatted: formatGBP(totalPence),
  };
}

export async function getReimbursementDetail(
  companyId: string,
  id: string,
  scope: RecordScope = "all",
) {
  const db = getDb();
  const [run] = await db
    .select({
      reimbursement: reimbursements,
      payee: users,
    })
    .from(reimbursements)
    .innerJoin(users, eq(reimbursements.payeeUserId, users.id))
    .where(
      and(
        eq(reimbursements.id, id),
        eq(reimbursements.companyId, companyId),
        scope === "pack" ? reimbursementInPack : undefined,
      ),
    )
    .limit(1);

  if (!run) return null;

  const items = await db
    .select({
      itemId: reimbursementItems.id,
      expense: expenses,
    })
    .from(reimbursementItems)
    .innerJoin(expenses, and(eq(reimbursementItems.expenseId, expenses.id), eq(expenses.companyId, companyId)))
    .where(
      and(
        eq(reimbursementItems.reimbursementId, id),
        rowOfCompany(reimbursementItems.reimbursementId, reimbursements, companyId),
      ),
    );

  return {
    ...run,
    totalFormatted: formatGBP(run.reimbursement.totalPence),
    /** The part of the run that paid claims since marked as not allowed. */
    disallowedPence: items.reduce(
      (t, i) => t + (i.expense.status === "disallowed" ? i.expense.amountPence : 0),
      0,
    ),
    items: items.map((i) => ({
      itemId: i.itemId,
      expense: {
        ...i.expense,
        amountFormatted: formatExpenseAmount(i.expense),
      },
    })),
  };
}

/** Outstanding reimbursable totals per founder. */
export async function getReimbursementBalances(companyId: string) {
  const db = getDb();
  const rows = await db
    .select({
      payeeUserId: expenses.paidByUserId,
      total: sum(expenses.amountPence).mapWith(Number),
      name: users.name,
      email: users.email,
    })
    .from(expenses)
    .leftJoin(users, eq(expenses.paidByUserId, users.id))
    .where(
      and(eq(expenses.companyId, companyId), eq(expenses.status, "reimbursable")),
    )
    .groupBy(expenses.paidByUserId, users.name, users.email);

  return rows
    .filter((r) => r.payeeUserId)
    .map((r) => ({
      payeeUserId: r.payeeUserId!,
      name: r.name || r.email || "Unknown",
      totalPence: r.total ?? 0,
      totalFormatted: formatGBP(r.total ?? 0),
    }));
}

export async function getOwedSummary(companyId: string, session: SessionUser) {
  const localId = await findLocalUserId(session.userId);
  const balances = await getReimbursementBalances(companyId);
  const owedToMe = localId
    ? balances.find((b) => b.payeeUserId === localId)
    : undefined;
  const owedToOthers = balances.filter((b) => b.payeeUserId !== localId);
  const othersTotal = owedToOthers.reduce((a, b) => a + b.totalPence, 0);
  return {
    owedToMePence: owedToMe?.totalPence ?? 0,
    owedToMeFormatted: formatGBP(owedToMe?.totalPence ?? 0),
    owedToCofoundersPence: othersTotal,
    owedToCofoundersFormatted: formatGBP(othersTotal),
    balances,
  };
}

export async function getReimbursementExportRows(companyId: string, id: string) {
  const detail = await getReimbursementDetail(companyId, id);
  if (!detail) return null;
  return detail;
}

/** Linked reimbursement run for an expense, if any. */
export async function getReimbursementForExpense(
  companyId: string,
  expenseId: string,
) {
  const db = getDb();
  const [row] = await db
    .select({
      reimbursementId: reimbursements.id,
      status: reimbursements.status,
      paidAt: reimbursements.paidAt,
      reference: reimbursements.reference,
      totalPence: reimbursements.totalPence,
      payeeName: users.name,
      payeeEmail: users.email,
    })
    .from(reimbursementItems)
    .innerJoin(reimbursements, eq(reimbursementItems.reimbursementId, reimbursements.id))
    .innerJoin(users, eq(reimbursements.payeeUserId, users.id))
    .where(
      and(
        eq(reimbursementItems.expenseId, expenseId),
        eq(reimbursements.companyId, companyId),
      ),
    )
    .limit(1);

  if (!row) return null;
  return {
    ...row,
    totalFormatted: formatGBP(row.totalPence),
    payeeLabel: row.payeeName || row.payeeEmail,
  };
}

export async function getReimbursementEditData(companyId: string, id: string) {
  const detail = await getReimbursementDetail(companyId, id);
  if (!detail) return null;

  const db = getDb();
  const payeeUserId = detail.reimbursement.payeeUserId;

  const reimbursable = await db
    .select({
      id: expenses.id,
      description: expenses.description,
      amountPence: expenses.amountPence,
      spentAt: expenses.spentAt,
      paidByUserId: expenses.paidByUserId,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.companyId, companyId),
        eq(expenses.status, "reimbursable"),
        eq(expenses.paidByUserId, payeeUserId),
      ),
    );

  const linkedElsewhere = await db
    .select({ expenseId: reimbursementItems.expenseId })
    .from(reimbursementItems)
    .innerJoin(reimbursements, eq(reimbursementItems.reimbursementId, reimbursements.id))
    .where(
      and(
        eq(reimbursements.companyId, companyId),
        ne(reimbursementItems.reimbursementId, id),
      ),
    );

  const blocked = new Set(linkedElsewhere.map((row) => row.expenseId));

  return {
    detail,
    payeeLabel: detail.payee.name || detail.payee.email,
    expenses: reimbursable.filter((expense) => !blocked.has(expense.id)),
    initialExpenseIds: detail.items.map((item) => item.expense.id),
    initialReference: detail.reimbursement.reference ?? "",
    initialReimbursementDate: detail.reimbursement.reimbursementDate ?? "",
  };
}
