import "server-only";
import { and, count, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { expenses, todaySnoozes } from "@/db/schema";
import { getBankReconciledThrough, listMilestonesReadyToBill } from "@/lib/close/checklist";
import { todayIsoDate } from "@/lib/dates";
import { getUpcomingDeadlines, HORIZON_DAYS } from "@/lib/deadlines/queries";
import { DEADLINE_HREF } from "@/lib/deadlines/effort";
import { listOverdueInvoices } from "@/lib/invoices/queries";
import { recentlyReminded, remindableInvoiceIds } from "@/lib/invoices/remind-now";
import { addDays } from "@/lib/ledger/corporation-tax";
import { formatGBP } from "@/lib/money";
import { getReimbursementBalances } from "@/lib/reimbursements/queries";
import { countRefundsToSort } from "@/lib/bank/refunds-to-sort";
import type { Permission } from "@/lib/roles";
import { rankToday, type TodayCandidate, type TodayItem } from "@/lib/today/rank";

/** Deadlines this close count for the list. Later ones wait for the calendar. */
export const TODAY_DEADLINE_DAYS = 30;
/** Overdue invoices considered, largest first. Only the top few could make the list. */
const CHASE_CANDIDATES = 5;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function whenDue(daysLeft: number): string {
  if (daysLeft < 0) return `${plural(-daysLeft, "day", "days")} late`;
  if (daysLeft === 0) return "due today";
  if (daysLeft === 1) return "due tomorrow";
  return `due in ${daysLeft} days`;
}

async function countPendingReceipts(companyId: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(expenses)
    .where(and(eq(expenses.companyId, companyId), eq(expenses.status, "pending")));
  return row?.total ?? 0;
}

/**
 * Everything that could go on the Today list, for what this person can open.
 * Each item links to a page their role can see.
 */
export async function getTodayCandidates(
  companyId: string,
  can: (permission: Permission) => boolean,
  today: string = todayIsoDate(),
): Promise<TodayCandidate[]> {
  const records = can("records:read");
  const filing = can("filing:read");
  const accounts = can("accounts:read");
  const [overdue, bank, receipts, deadlines, milestones, reimbursements, refunds] = await Promise.all([
    records ? listOverdueInvoices(companyId, CHASE_CANDIDATES) : [],
    records ? getBankReconciledThrough(companyId) : null,
    records ? countPendingReceipts(companyId) : 0,
    filing ? getUpcomingDeadlines(companyId, TODAY_DEADLINE_DAYS, today) : [],
    accounts ? listMilestonesReadyToBill(companyId, today) : [],
    records ? getReimbursementBalances(companyId) : [],
    records ? countRefundsToSort(companyId) : 0,
  ]);

  const write = can("accounts:write");
  const overdueIds = overdue.map((inv) => inv.id);
  const [reminded, remindable] = await Promise.all([
    recentlyReminded(companyId, overdueIds),
    write ? remindableInvoiceIds(companyId, overdueIds) : new Set<string>(),
  ]);

  const candidates: TodayCandidate[] = [];

  for (const inv of overdue) {
    // A reminder went in the last day, by schedule or by hand: nothing to do today.
    if (reminded.has(inv.id)) continue;
    const late = inv.dueDate ? daysBetween(inv.dueDate, today) : 0;
    candidates.push({
      key: `chase:${inv.id}`,
      kind: "chase",
      title: `Chase ${inv.clientName} for ${inv.balanceFormatted}`,
      detail: `Invoice ${inv.number}, ${plural(late, "day", "days")} late`,
      href: `/invoices/${inv.id}`,
      actionLabel: "Open invoice",
      dueInDays: -late,
      amountPence: inv.balancePence,
      minutes: 5,
      quick: remindable.has(inv.id) ? { type: "remind", invoiceId: inv.id } : undefined,
    });
  }

  for (const d of deadlines) {
    candidates.push({
      key: `deadline:${d.kind}:${d.dueDate}`,
      kind: "deadline",
      title: `${d.label} ${whenDue(d.daysLeft)}`,
      detail: d.period ?? undefined,
      href: DEADLINE_HREF[d.kind] ?? "/deadlines",
      actionLabel: d.kind === "vat_return" ? "Open VAT returns" : "See what's needed",
      dueInDays: d.daysLeft,
      amountPence: 0,
      minutes: 30,
      quick: write ? { type: "deadline_done", deadlineKind: d.kind, dueDate: d.dueDate } : undefined,
    });
  }

  if (bank && bank.unreconciled > 0) {
    candidates.push({
      key: "bank",
      kind: "bank",
      title: `Match ${plural(bank.unreconciled, "bank transaction", "bank transactions")}`,
      detail: "So your books agree with the bank",
      href: "/transactions?reconciliation=unreconciled",
      actionLabel: "Start matching",
      dueInDays: null,
      amountPence: 0,
      count: bank.unreconciled,
      minutes: Math.min(bank.unreconciled, 30),
    });
  }

  if (receipts > 0) {
    candidates.push({
      key: "receipts",
      kind: "receipts",
      title: `Review ${plural(receipts, "receipt", "receipts")}`,
      detail: "They don't count as costs until you do",
      href: "/expenses?status=pending",
      actionLabel: "Review receipts",
      dueInDays: null,
      amountPence: 0,
      count: receipts,
      minutes: Math.min(receipts * 2, 30),
    });
  }

  if (refunds > 0) {
    candidates.push({
      key: "refunds",
      kind: "refunds",
      title: `Sort ${plural(refunds, "refund", "refunds")}`,
      detail: "Say which cost each one refunds",
      href: "/transactions?reconciliation=refund_to_sort",
      actionLabel: "Sort refunds",
      dueInDays: null,
      amountPence: 0,
      count: refunds,
      minutes: Math.min(refunds * 2, 20),
    });
  }

  for (const m of milestones) {
    candidates.push({
      key: `milestone:${m.orderId}:${m.dueDate}`,
      kind: "milestone",
      title: `Invoice ${m.orderNumber}: ${m.label}`,
      detail: `${formatGBP(m.amountPence)} ready to bill`,
      href: `/orders/${m.orderId}`,
      actionLabel: "Open order",
      dueInDays: daysBetween(today, m.dueDate),
      amountPence: m.amountPence,
      minutes: 5,
      quick: write ? { type: "invoice_milestone", orderId: m.orderId, milestoneId: m.milestoneId } : undefined,
    });
  }

  for (const r of reimbursements) {
    if (r.totalPence <= 0) continue;
    candidates.push({
      key: `reimburse:${r.payeeUserId}`,
      kind: "reimbursement",
      title: `Pay back ${r.name} ${r.totalFormatted}`,
      detail: "For expenses they paid themselves",
      href: "/reimbursements",
      actionLabel: "Open reimbursements",
      dueInDays: null,
      amountPence: r.totalPence,
      minutes: 5,
    });
  }

  return candidates;
}

/** The item keys this person said "Not now" to that are still hidden. */
export async function listSnoozedKeys(
  companyId: string,
  userId: string,
  today: string = todayIsoDate(),
): Promise<Set<string>> {
  const rows = await getDb()
    .select({ itemKey: todaySnoozes.itemKey })
    .from(todaySnoozes)
    .where(
      and(
        eq(todaySnoozes.companyId, companyId),
        eq(todaySnoozes.userId, userId),
        gt(todaySnoozes.until, today),
      ),
    );
  return new Set(rows.map((r) => r.itemKey));
}

/** Hide one item for this person until tomorrow. */
export async function snoozeTodayItem(
  companyId: string,
  userId: string,
  itemKey: string,
  today: string = todayIsoDate(),
): Promise<void> {
  const until = addDays(today, 1);
  await getDb()
    .insert(todaySnoozes)
    .values({ companyId, userId, itemKey, until })
    .onConflictDoUpdate({
      target: [todaySnoozes.companyId, todaySnoozes.userId, todaySnoozes.itemKey],
      set: { until },
    });
}

export type TodayList = {
  items: TodayItem[];
  /** When the list is empty: the next deadline, to show what's coming. */
  nextDeadline: { label: string; dueDate: string } | null;
};

/** The Today list for one person in one company. */
export async function getTodayList(
  companyId: string,
  userId: string | null,
  can: (permission: Permission) => boolean,
  today: string = todayIsoDate(),
): Promise<TodayList> {
  const [candidates, snoozed] = await Promise.all([
    getTodayCandidates(companyId, can, today),
    userId ? listSnoozedKeys(companyId, userId, today) : new Set<string>(),
  ]);
  const items = rankToday(candidates, snoozed);
  let nextDeadline: TodayList["nextDeadline"] = null;
  if (items.length === 0 && can("filing:read")) {
    const [next] = await getUpcomingDeadlines(companyId, HORIZON_DAYS, today);
    if (next) nextDeadline = { label: next.label, dueDate: next.dueDate };
  }
  return { items, nextDeadline };
}
