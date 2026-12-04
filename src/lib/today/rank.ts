/**
 * The Today list: at most three things to do now, the most important first.
 * Pure, so the ranking can be tested without a database.
 */

/** No more than this many items, however much is waiting. */
export const TODAY_LIMIT = 3;

export type TodayKind =
  | "chase"
  | "deadline"
  | "bank"
  | "receipts"
  | "milestone"
  | "reimbursement";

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

export type TodayItem = TodayCandidate & { score: number };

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
  return candidates
    .filter((c) => !snoozed.has(c.key))
    .map((c) => ({ ...c, score: scoreCandidate(c) }))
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
