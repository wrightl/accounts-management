import type { ExpenseStatus } from "@/lib/expenses/categories";
import { formatGBP } from "@/lib/money";

export const DISALLOW_REASON_MAX = 500;
/** How many claims can be marked in one go. */
export const DISALLOW_MAX_CLAIMS = 200;

/**
 * Only something a person paid for is a claim. A cost the company paid itself
 * has nobody to owe it back, and is put right through its category instead.
 */
export const DISALLOWABLE_STATUSES = ["reimbursable", "reimbursed"] as const;

export function canDisallow(status: ExpenseStatus): boolean {
  return (DISALLOWABLE_STATUSES as readonly string[]).includes(status);
}

export type ClaimToDisallow = {
  status: ExpenseStatus;
  spentAt: string | null;
  amountPence: number;
  paidByName: string | null;
};

/** What marking these claims as not allowed will change, to show before saving. */
export function disallowEffects(
  claims: readonly ClaimToDisallow[],
  openingBalancesAsAt: string | null,
): string[] {
  const inOpening = (c: ClaimToDisallow) =>
    openingBalancesAsAt !== null && c.spentAt !== null && c.spentAt <= openingBalancesAsAt;
  const byPerson = (status: ExpenseStatus) => {
    const totals = new Map<string, number>();
    for (const c of claims) {
      if (c.status !== status || inOpening(c)) continue;
      const name = c.paidByName ?? "The person who paid";
      totals.set(name, (totals.get(name) ?? 0) + c.amountPence);
    }
    return [...totals];
  };
  const coveredPence = claims.filter(inOpening).reduce((t, c) => t + c.amountPence, 0);
  return [
    ...byPerson("reimbursed").map(
      ([name, pence]) => `${name} was paid back ${formatGBP(pence)}, and will now owe it to the company.`,
    ),
    ...byPerson("reimbursable").map(
      ([name, pence]) => `The company will no longer owe ${name} ${formatGBP(pence)}.`,
    ),
    ...(coveredPence > 0
      ? [
          `Your opening balances already cover ${formatGBP(coveredPence)} of this, so it won't change today's director's loan balances.`,
        ]
      : []),
  ];
}
