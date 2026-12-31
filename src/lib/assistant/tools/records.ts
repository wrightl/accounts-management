import "server-only";
import { z } from "zod";
import { and, count, desc, eq, gte, ilike, lte, or, sql, sum } from "drizzle-orm";
import { getDb } from "@/db";
import {
  bankAccounts,
  bankTransactions,
  expenses,
  reconciliationMatches,
  reimbursementItems,
  reimbursements,
  users,
} from "@/db/schema";
import { expenseInPack, reimbursementInPack, sharedNote, type RecordScope } from "@/lib/accountant/record-scope";
import { bankSearchPattern } from "@/lib/bank/list-params";
import { matchOfCompany } from "@/lib/bank/match-scope";
import { bankListWhere, listBankTransactions } from "@/lib/bank/queries";
import { formatIsoDateUk, todayIsoDate } from "@/lib/dates";
import { EXPENSE_STATUS_FILTER_OPTIONS } from "@/lib/expenses/list-params";
import { expenseCountsAsCost } from "@/lib/expenses/accounts-scope";
import { expenseStatusLabel, type ExpenseStatus } from "@/lib/expenses/categories";
import { getExpenseDetail } from "@/lib/expenses/queries";
import { getDirectorLoanAccounts, listDirectorLoanEntryPage } from "@/lib/ledger/queries";
import { fetchPage, LIST_PAGE_SIZE } from "@/lib/list-paging";
import { formatExpenseAmount, formatGBP } from "@/lib/money";
import { formatExpenseRef, formatReimbursementRef, parseRefSearch } from "@/lib/references";
import { getReimbursementDetail, listReimbursementPage } from "@/lib/reimbursements/queries";
import {
  defineTool,
  isoDate,
  openPeriodLabel,
  pageInfo,
  pageNumber,
  type AssistantTool,
} from "./define";

const EXPENSE_STATUSES = EXPENSE_STATUS_FILTER_OPTIONS.map((o) => o.value) as [
  ExpenseStatus,
  ...ExpenseStatus[],
];

const DIRECTOR_LOAN_ENTRY_LABELS: Record<string, string> = {
  drawing: "Director took money out",
  paid_in: "Director paid money in",
};

/** The day a run was paid, in UK time: the date the director's loan uses. */
const paidDate = (paidAt: Date | null) => (paidAt ? todayIsoDate(paidAt) : null);

/** An accountant sees paid runs only, as on the Reimbursements page. */
const visibleRun = (scope: RecordScope) => (scope === "pack" ? reimbursementInPack : undefined);

/** The confirmed bank payment behind an expense or a reimbursement run, if there is one. */
async function bankPaymentFor(
  companyId: string,
  record: { expenseId: string } | { reimbursementId: string },
) {
  const [row] = await getDb()
    .select({
      date: bankTransactions.bookedAt,
      amountPence: bankTransactions.amountPence,
      payee: sql<string | null>`coalesce(${bankTransactions.counterparty}, ${bankTransactions.description})`,
      reference: bankTransactions.reference,
    })
    .from(reconciliationMatches)
    .innerJoin(bankTransactions, eq(bankTransactions.id, reconciliationMatches.bankTransactionId))
    .innerJoin(
      bankAccounts,
      and(eq(bankAccounts.id, bankTransactions.bankAccountId), eq(bankAccounts.companyId, companyId)),
    )
    .where(
      and(
        matchOfCompany(companyId),
        eq(reconciliationMatches.confirmed, true),
        "expenseId" in record
          ? eq(reconciliationMatches.expenseId, record.expenseId)
          : eq(reconciliationMatches.reimbursementId, record.reimbursementId),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { amountPence, ...payment } = row;
  return { ...payment, amount: formatGBP(amountPence) };
}

export const EXPENSE_TOOLS: readonly AssistantTool[] = [
  defineTool({
    name: "search_expenses",
    description:
      "List expenses, with the total of all matches. Every filter is optional: dates, text (description, category or EXP reference), status, and who paid. Each shows its status, who paid and any reimbursement it's on. Statuses: reimbursable (someone paid personally and is still owed), reimbursed, company_paid, recorded, in_opening_balance (someone paid personally, and it is already in the opening director's loan balances, so it isn't owed again), pending (waiting for review) and disallowed (a claim marked as not allowed). The last two aren't counted in the books, so they are left out unless asked for by status.",
    permission: "records:read",
    href: "/expenses",
    inputSchema: z.object({
      from: isoDate.optional().describe("Spent on or after"),
      to: isoDate.optional().describe("Spent on or before"),
      text: z.string().min(2).max(80).optional(),
      status: z.enum(EXPENSE_STATUSES).optional(),
      paidBy: z.string().min(1).max(80).optional().describe("Part of the name of the person who paid"),
      sort: z.enum(["largest", "newest"]).default("largest"),
      page: pageNumber,
    }),
    execute: async ({ companyId, recordScope, sources }, { from, to, text, status, paidBy, sort, page }) => {
      sources.push(`Expenses${text ? ` matching "${text}"` : ""}, ${openPeriodLabel(from, to)}`);
      const pattern = text ? bankSearchPattern(text) : null;
      const payer = paidBy ? bankSearchPattern(paidBy) : null;
      const refNumber = text ? parseRefSearch(text, "EXP") : null;
      const where = and(
        eq(expenses.companyId, companyId),
        // Pending expenses are the team's unfinished work, so never an accountant's to see.
        recordScope === "pack" ? expenseInPack : undefined,
        status ? eq(expenses.status, status) : expenseCountsAsCost,
        from ? gte(expenses.spentAt, from) : undefined,
        to ? lte(expenses.spentAt, to) : undefined,
        pattern
          ? or(
              ilike(expenses.description, pattern),
              ilike(expenses.category, pattern),
              refNumber === null ? undefined : eq(expenses.refNumber, refNumber),
            )
          : undefined,
        payer ? or(ilike(users.name, payer), ilike(users.email, payer)) : undefined,
      );
      const newestFirst = [desc(expenses.spentAt), desc(expenses.createdAt), desc(expenses.id)];
      const db = getDb();
      let grossPence = 0;
      const found = await fetchPage(
        { page, pageSize: LIST_PAGE_SIZE },
        async () => {
          const [row] = await db
            .select({ n: count(), gross: sum(expenses.amountPence).mapWith(Number) })
            .from(expenses)
            .leftJoin(users, eq(expenses.paidByUserId, users.id))
            .where(where);
          grossPence = row?.gross ?? 0;
          return row?.n ?? 0;
        },
        ({ limit, offset }) =>
          db
            .select({
              refNumber: expenses.refNumber,
              date: expenses.spentAt,
              description: expenses.description,
              category: expenses.category,
              amountPence: expenses.amountPence,
              detectedCurrency: expenses.detectedCurrency,
              originalAmountMinor: expenses.originalAmountMinor,
              status: expenses.status,
              paidBy: sql<string | null>`coalesce(${users.name}, ${users.email})`,
              runNumber: reimbursements.refNumber,
            })
            .from(expenses)
            .leftJoin(users, eq(expenses.paidByUserId, users.id))
            // One run at most: an expense can only be on one.
            .leftJoin(reimbursementItems, eq(reimbursementItems.expenseId, expenses.id))
            .leftJoin(
              reimbursements,
              and(
                eq(reimbursements.id, reimbursementItems.reimbursementId),
                eq(reimbursements.companyId, companyId),
                visibleRun(recordScope),
              ),
            )
            .where(where)
            .orderBy(...(sort === "newest" ? newestFirst : [desc(expenses.amountPence), ...newestFirst]))
            .limit(limit)
            .offset(offset),
      );
      return {
        ...pageInfo(found),
        totalIncludingVat: formatGBP(grossPence),
        expenses: found.rows.map((r) => ({
          reference: formatExpenseRef(r.refNumber),
          date: r.date,
          description: r.description,
          category: r.category,
          amount: formatExpenseAmount(r),
          status: expenseStatusLabel(r.status),
          paidBy: r.paidBy,
          reimbursement: r.runNumber === null ? null : formatReimbursementRef(r.runNumber),
        })),
      };
    },
  }),
  defineTool({
    name: "get_expense",
    description:
      "One expense in full by its EXP reference: amount, VAT, status, who paid, client, receipts, why a claim isn't allowed, the reimbursement it's on and the bank payment it's matched to.",
    permission: "records:read",
    href: "/expenses",
    inputSchema: z.object({ reference: z.string().min(1).max(20).describe("Such as EXP-0156") }),
    execute: async ({ companyId, recordScope, sources }, { reference }) => {
      const missing = { error: `No expense with the reference ${reference}.` };
      const refNumber = parseRefSearch(reference, "EXP");
      if (refNumber === null) return missing;
      const [row] = await getDb()
        .select({
          id: expenses.id,
          runNumber: reimbursements.refNumber,
          runStatus: reimbursements.status,
          runPaidAt: reimbursements.paidAt,
        })
        .from(expenses)
        .leftJoin(reimbursementItems, eq(reimbursementItems.expenseId, expenses.id))
        .leftJoin(
          reimbursements,
          and(
            eq(reimbursements.id, reimbursementItems.reimbursementId),
            eq(reimbursements.companyId, companyId),
            visibleRun(recordScope),
          ),
        )
        .where(and(eq(expenses.companyId, companyId), eq(expenses.refNumber, refNumber)))
        .limit(1);
      const detail = row ? await getExpenseDetail(companyId, row.id, recordScope) : null;
      if (!row || !detail) return missing;
      const { expense, paidBy, client, receipts, disallowedByName } = detail;
      sources.push(`Expense ${formatExpenseRef(expense.refNumber)}`);
      return {
        reference: formatExpenseRef(expense.refNumber),
        date: expense.spentAt,
        description: expense.description,
        category: expense.category,
        amount: expense.amountFormatted,
        vat: formatGBP(expense.vatPence),
        status: expenseStatusLabel(expense.status),
        ...(expense.disallowedAt
          ? {
              notAllowed: {
                reason: expense.disallowedReason,
                markedOn: todayIsoDate(expense.disallowedAt),
                markedBy: disallowedByName,
                effect: "Left out of costs, tax and director's loans",
              },
            }
          : {}),
        paidBy: paidBy ? paidBy.name || paidBy.email : null,
        client: client ? client.companyName || client.name : null,
        rechargeToClient: expense.billable,
        mileageMiles: expense.mileageMiles,
        note: recordScope === "pack" ? sharedNote(expense) : expense.notes,
        receipts: receipts.map((r) => r.filename),
        reimbursement:
          row.runNumber === null
            ? null
            : {
                reference: formatReimbursementRef(row.runNumber),
                status: row.runStatus,
                paidOn: paidDate(row.runPaidAt),
              },
        bankPayment: await bankPaymentFor(companyId, { expenseId: expense.id }),
        openInAlfa: `/expenses/${expense.id}`,
      };
    },
  }),
  defineTool({
    name: "search_reimbursements",
    description:
      "List reimbursements: money the company paid, or is due to pay, back to people for expenses they paid personally. Filter by status, or text (REIMB reference, payment reference or the person's name). Newest first, with the total of all matches.",
    permission: "records:read",
    href: "/reimbursements",
    inputSchema: z.object({
      status: z.enum(["pending", "paid"]).optional(),
      text: z.string().min(1).max(80).optional(),
      page: pageNumber,
    }),
    execute: async ({ companyId, recordScope, sources }, { status, text, page }) => {
      sources.push("Reimbursements");
      const found = await listReimbursementPage(companyId, {
        scope: recordScope,
        status,
        q: text,
        sort: "created",
        dir: "desc",
        page,
        pageSize: LIST_PAGE_SIZE,
      });
      return {
        ...pageInfo(found),
        total: found.totalFormatted,
        reimbursements: found.rows.map((r) => ({
          reference: formatReimbursementRef(r.refNumber),
          paidTo: r.payeeName || r.payeeEmail,
          status: r.status,
          amount: r.totalFormatted,
          paidOn: paidDate(r.paidAt),
          plannedFor: r.status === "pending" ? r.reimbursementDate : null,
          paymentReference: r.reference,
        })),
      };
    },
  }),
  defineTool({
    name: "get_reimbursement",
    description:
      "One reimbursement in full by its REIMB reference: who was paid, when, each expense on it, and the bank payment it's matched to.",
    permission: "records:read",
    href: "/reimbursements",
    inputSchema: z.object({ reference: z.string().min(1).max(20).describe("Such as REIMB-0002") }),
    execute: async ({ companyId, recordScope, sources }, { reference }) => {
      const missing = { error: `No reimbursement with the reference ${reference}.` };
      const refNumber = parseRefSearch(reference, "REIMB");
      if (refNumber === null) return missing;
      const [row] = await getDb()
        .select({ id: reimbursements.id })
        .from(reimbursements)
        .where(and(eq(reimbursements.companyId, companyId), eq(reimbursements.refNumber, refNumber)))
        .limit(1);
      const detail = row ? await getReimbursementDetail(companyId, row.id, recordScope) : null;
      if (!detail) return missing;
      const { reimbursement: run, payee } = detail;
      sources.push(`Reimbursement ${formatReimbursementRef(run.refNumber)}`);
      const items = detail.items
        .map((i) => i.expense)
        .sort((a, b) => (a.spentAt ?? "").localeCompare(b.spentAt ?? "") || a.refNumber - b.refNumber);
      const itemsPence = items.reduce((t, e) => t + e.amountPence, 0);
      return {
        reference: formatReimbursementRef(run.refNumber),
        paidTo: payee.name || payee.email,
        status: run.status,
        amount: detail.totalFormatted,
        paidOn: paidDate(run.paidAt),
        plannedFor: run.status === "pending" ? run.reimbursementDate : null,
        paymentReference: run.reference,
        expenses: items.map((e) => ({
          reference: formatExpenseRef(e.refNumber),
          date: e.spentAt,
          description: e.description,
          category: e.category,
          amount: e.amountFormatted,
          status: expenseStatusLabel(e.status),
        })),
        expensesTotal: formatGBP(itemsPence),
        ...(detail.disallowedPence > 0
          ? {
              notAllowed: `${formatGBP(detail.disallowedPence)} of this paid claims since marked as not allowed, so it became money they owe the company. directors_loans has what is left to pay back`,
            }
          : {}),
        ...(itemsPence === run.totalPence
          ? {}
          : { difference: `${formatGBP(run.totalPence - itemsPence)} isn't explained by the expenses listed` }),
        bankPayment: await bankPaymentFor(companyId, { reimbursementId: run.id }),
        openInAlfa: `/reimbursements/${run.id}`,
      };
    },
  }),
];

export const BANK_TOOLS: readonly AssistantTool[] = [
  defineTool({
    name: "search_bank_payments",
    description:
      "List bank transactions, newest first, with total money out and in for all matches. Every filter is optional: dates, text (payee, reference or description), direction, bank category, and whether each is matched to a record or explained. Each shows what it's matched to; use matched: false for those nobody has matched or explained yet.",
    permission: "records:read",
    href: "/transactions",
    inputSchema: z.object({
      from: isoDate.optional(),
      to: isoDate.optional(),
      text: z.string().min(2).max(80).optional(),
      direction: z.enum(["out", "in"]).optional(),
      category: z.string().min(1).max(80).optional().describe("Bank spending category, exactly as Alfa names it"),
      matched: z.boolean().optional(),
      page: pageNumber,
    }),
    execute: async (
      { companyId, recordScope, sources },
      { from, to, text, direction, category, matched, page },
    ) => {
      sources.push(`Bank transactions${text ? ` matching "${text}"` : ""}, ${openPeriodLabel(from, to)}`);
      const filters = {
        q: text ?? "",
        type: direction === "out" ? ("outgoing" as const) : direction === "in" ? ("incoming" as const) : ("" as const),
        category: category ?? "",
        reconciliation:
          matched === undefined ? ("" as const) : matched ? ("reconciled" as const) : ("unreconciled" as const),
        from: from ?? "",
        to: to ?? "",
      };
      const [[totals], found] = await Promise.all([
        getDb()
          .select({
            out: sql<number>`coalesce(sum(-${bankTransactions.amountPence}) filter (where ${bankTransactions.amountPence} < 0), 0)`.mapWith(Number),
            in: sql<number>`coalesce(sum(${bankTransactions.amountPence}) filter (where ${bankTransactions.amountPence} > 0), 0)`.mapWith(Number),
          })
          .from(bankTransactions)
          .where(bankListWhere(companyId, filters)),
        listBankTransactions(companyId, { ...filters, page, scope: recordScope }),
      ]);
      return {
        ...pageInfo(found),
        moneyOut: formatGBP(totals?.out ?? 0),
        moneyIn: formatGBP(totals?.in ?? 0),
        payments: found.rows.map((r) => ({
          date: r.bookedAt,
          direction: r.amountPence < 0 ? "out" : "in",
          amount: formatGBP(Math.abs(r.amountPence)),
          payee: r.counterparty ?? r.description,
          reference: r.reference,
          category: r.spendingCategory,
          account: r.bankAccountName,
          matchedTo: r.reconciled ? r.matchLabel : null,
          suggestedMatch: r.suggested ? r.matchLabel : null,
        })),
      };
    },
  }),
];

export const DIRECTOR_LOAN_TOOLS: readonly AssistantTool[] = [
  defineTool({
    name: "directors_loans",
    description:
      "Each director's loan account balance (positive: company owes them; negative: they owe the company), and what makes it up: the opening balance, expenses they paid personally, reimbursements, and money taken out and paid in.",
    permission: "filing:read",
    href: "/directors-loans",
    ltdOnly: true,
    inputSchema: z.object({}),
    execute: async ({ companyId, sources }) => {
      sources.push("Director's loans");
      const d = await getDirectorLoanAccounts(companyId);
      const start = d.settings.openingBalancesAsAt;
      return {
        basis: start
          ? `Starts from the opening balances at ${formatIsoDateUk(start)}. Expenses, reimbursements and entries up to that date are already in them, so they aren't counted again.`
          : "No opening balances are set, so everything recorded in Alfa counts.",
        directors: d.directors.map((x) => ({
          director: x.name,
          balance: formatGBP(x.balancePence),
          madeUpOf: {
            openingBalance: formatGBP(x.openingPence),
            expensesPaidPersonally: formatGBP(x.paidPersonallyPence),
            reimbursed: formatGBP(0 - x.reimbursedPence),
            tookOut: formatGBP(0 - x.drawingsPence),
            paidIn: formatGBP(x.paidInPence),
          },
          warnings: x.warnings.map((w) => w.kind),
        })),
      };
    },
  }),
  defineTool({
    name: "directors_loan_entries",
    description:
      "The money directors took out of the company or paid into it, as entered on the Director's loans page, newest first. Leaves out opening balances, expenses and reimbursements, which directors_loans totals.",
    permission: "filing:read",
    href: "/directors-loans",
    ltdOnly: true,
    inputSchema: z.object({ page: pageNumber }),
    execute: async ({ companyId, sources }, { page }) => {
      sources.push("Director's loan entries");
      const found = await listDirectorLoanEntryPage(companyId, { page, pageSize: LIST_PAGE_SIZE });
      return {
        ...pageInfo(found),
        entries: found.rows.map((e) => ({
          date: e.entryDate,
          director: e.directorName,
          what: DIRECTOR_LOAN_ENTRY_LABELS[e.kind] ?? e.kind,
          amount: formatGBP(e.amountPence),
          description: e.description,
        })),
      };
    },
  }),
];
