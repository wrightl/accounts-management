/**
 * The Today list: at most three things to do now, the most important first.
 * Pure, so the ranking can be tested without a database.
 */
import { formatGBP } from "@/lib/money";

/** No more than this many items, however much is waiting. */
export const TODAY_LIMIT = 3;

export type TodayKind =
  | "chase"
  | "deadline"
  | "bank"
  | "receipts"
  | "milestone"
  | "reimbursement"
  | "refunds";

/**
 * Finishes the item without leaving the Overview, through an action Alfa
 * already has. Only offered to people who can change the books.
 */
export type TodayQuickAction =
  | { type: "remind"; invoiceId: string }
  | { type: "invoice_milestone"; orderId: string; milestoneId: string }
  | { type: "deadline_done"; deadlineKind: string; dueDate: string };

export type TodayCandidate = {
  /** Stable across days, so "Not now" can hide it: `chase:<invoice id>`, `bank`. */
  key: string;
  kind: TodayKind;
  title: string;
  detail?: string;
  /** The one place it gets done. */
  href: string;
  actionLabel: string;
  /** Days until it's due; negative when late, null when it has no date. */
  dueInDays: number | null;
  /** Money that depends on it, in pence; 0 when none. */
  amountPence: number;
  /** How many records it covers, for items that clear a pile. */
  count?: number;
  /** About how long it takes, in minutes. */
  minutes: number;
  quick?: TodayQuickAction;
};

export type TodayItem = TodayCandidate & {
  score: number;
  /** One plain sentence on why it matters now, from the same things the score weighs. */
  why: string;
};

/** Late beats due soon, and the longer late the higher, up to a month. */
function urgency(dueInDays: number | null): number {
  if (dueInDays === null) return 0;
  if (dueInDays <= 0) return 50 + Math.min(-dueInDays, 30);
  // Falls to nothing a month out.
  return Math.max(0, 40 - (dueInDays * 40) / 30);
}

/** Grows with the amount, but slowly: £10,000 isn't 10 times more pressing than £1,000. */
function money(amountPence: number): number {
  return 8 * Math.log10(1 + Math.max(0, amountPence) / 100);
}

/** A bigger pile is worth clearing sooner, again slowly. */
function pile(count: number | undefined): number {
  return count ? 4 * Math.log2(1 + count) : 0;
}

export function scoreCandidate(c: TodayCandidate): number {
  return urgency(c.dueInDays) + money(c.amountPence) + pile(c.count) - c.minutes / 10;
}

/**
 * The top `limit` candidates, leaving out any snoozed. Ties go to the one due
 * soonest, then to the key, so the list doesn't reshuffle between visits.
 */
export function rankToday(
  candidates: TodayCandidate[],
  snoozed: ReadonlySet<string> = new Set(),
  limit: number = TODAY_LIMIT,
): TodayItem[] {
  const visible = candidates.filter((c) => !snoozed.has(c.key));
  return visible
    .map((c) => ({ ...c, score: scoreCandidate(c), why: whyNow(c, visible) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.dueInDays ?? Infinity) - (b.dueInDays ?? Infinity) ||
        a.key.localeCompare(b.key),
    )
    .slice(0, Math.max(0, Math.min(limit, TODAY_LIMIT)));
}

/** What `Not now` keys look like, so a request can't store anything else. */
export const TODAY_KEY_PATTERN = /^[a-z_]+(:[A-Za-z0-9_-]{1,80}){0,2}$/;

function days(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/**
 * Why this item matters now, in one sentence, from what its score weighs: how
 * late or soon, the money at stake and the size of the pile. `all` is the
 * candidates still showing (not hidden with Not now), so an invoice can be
 * called the biggest overdue one still to chase.
 */
export function whyNow(item: TodayCandidate, all: readonly TodayCandidate[]): string {
  const d = item.dueInDays;
  switch (item.kind) {
    case "chase": {
      // Not late yet, or no due date: nothing to say about lateness.
      if (d === null || d >= 0) return d === 0 ? "It's due today." : "A short reminder now helps it get paid on time.";
      // Compared only with other overdue invoices still showing, so it is the
      // biggest of those, not of every unpaid invoice.
      const chases = all.filter((c) => c.kind === "chase" && c.dueInDays !== null && c.dueInDays < 0);
      const biggest =
        chases.length > 1 && chases.every((c) => c.key === item.key || c.amountPence < item.amountPence);
      return `It's ${days(-d)} late${biggest ? " and it's the biggest overdue invoice still to chase" : ""}. A short reminder is often all it takes.`;
    }
    case "deadline":
      if (d !== null && d < 0) return `It's ${days(-d)} overdue, so the sooner it's done the better.`;
      if (d === 0) return "It's due today.";
      if (d === null) return "Starting now leaves time if anything turns out to be missing.";
      return `It's due in ${days(d)}. Starting now leaves time if anything turns out to be missing.`;
    case "bank":
      return `Your figures are only right once the bank is matched. It takes about ${item.minutes} minutes.`;
    case "receipts":
      return "They don't count as costs until you review them, so your profit and tax look higher than they are.";
    case "milestone":
      return `${formatGBP(item.amountPence)} is ready to bill, and you can't be paid until it's invoiced.`;
    case "refunds":
      return "They count as income until you say which cost they refund, so your income and costs both look higher than they are.";
    case "reimbursement":
      return `They paid ${formatGBP(item.amountPence)} with their own money, so it's fair to pay them back soon.`;
  }
}
