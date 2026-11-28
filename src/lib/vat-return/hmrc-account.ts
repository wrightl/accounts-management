/**
 * Working with what HMRC says the company owes and has paid for VAT (roadmap
 * item 18, PR 5). Pure, so Safe to pay, the forecast and the VAT returns page
 * share one reading of it and it can be tested without a database.
 */

export interface StoredVatLiability {
  type: string;
  periodStart: string | null;
  periodEnd: string | null;
  originalAmountPence: number;
  outstandingAmountPence: number | null;
  dueDate: string | null;
}

export interface StoredVatPayment {
  id: string;
  amountPence: number;
  receivedOn: string | null;
}

export interface BankDebit {
  id: string;
  bookedAt: string;
  /** Negative: money out. */
  amountPence: number;
  description: string;
}

export interface MatchedVatPayment extends StoredVatPayment {
  bankTransaction: BankDebit | null;
}

/** HMRC's amounts are pounds with pence; Alfa keeps whole pence. */
export function poundsToPence(pounds: number): number {
  return Math.round(pounds * 100);
}

/** A bank payment this many days before HMRC's received date can still be the one. */
export const MATCH_DAYS_BEFORE = 5;
/** ...and this many days after, for a bank that books late. */
export const MATCH_DAYS_AFTER = 3;

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86_400_000;
}

/**
 * Pair each HMRC payment with the bank debit that paid it: the same amount,
 * dated within a few days of when HMRC received it, closest date first. Each
 * bank row pays at most one HMRC payment, and payments are paired in date
 * order so two equal payments a quarter apart each get their own row.
 */
export function matchVatPaymentsToBank(payments: StoredVatPayment[], debits: BankDebit[]): MatchedVatPayment[] {
  const used = new Set<string>();
  const order = [...payments].sort((a, b) => (a.receivedOn ?? "").localeCompare(b.receivedOn ?? ""));
  const matches = new Map<string, BankDebit>();
  for (const p of order) {
    if (!p.receivedOn || p.amountPence <= 0) continue;
    const received = dayNumber(p.receivedOn);
    let best: { debit: BankDebit; distance: number } | null = null;
    for (const d of debits) {
      if (used.has(d.id) || d.amountPence !== -p.amountPence) continue;
      const offset = dayNumber(d.bookedAt) - received;
      if (offset < -MATCH_DAYS_BEFORE || offset > MATCH_DAYS_AFTER) continue;
      const distance = Math.abs(offset);
      // Closest wins; on a tie, the earlier bank row, since the bank pays first.
      if (!best || distance < best.distance || (distance === best.distance && d.bookedAt < best.debit.bookedAt)) {
        best = { debit: d, distance };
      }
    }
    if (best) {
      used.add(best.debit.id);
      matches.set(p.id, best.debit);
    }
  }
  return payments.map((p) => ({ ...p, bankTransaction: matches.get(p.id) ?? null }));
}

/** Liabilities with money still to pay, soonest due first. */
export function outstandingLiabilities(liabilities: StoredVatLiability[]): StoredVatLiability[] {
  return liabilities
    .filter((l) => (l.outstandingAmountPence ?? 0) > 0)
    .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
}

/**
 * Whether HMRC already has a charge for a VAT quarter, so Alfa's own estimate
 * from the books should give way to it. Periods are compared by overlap, as
 * HMRC's dates can differ from the quarter Alfa works out by a few days.
 */
export function hmrcChargesPeriod(
  liabilities: StoredVatLiability[],
  period: { start: string; end: string },
): boolean {
  return liabilities.some(
    (l) => l.periodStart && l.periodEnd && l.periodEnd >= period.start && l.periodStart <= period.end,
  );
}

/** "VAT Return Debit Charge" reads as the return itself; other charges keep HMRC's name. */
export function liabilityLabel(l: StoredVatLiability, formatDate: (iso: string) => string): string {
  const period = l.periodStart && l.periodEnd ? `${formatDate(l.periodStart)} to ${formatDate(l.periodEnd)}` : null;
  const isReturn = /return debit charge/i.test(l.type);
  const what = isReturn ? "VAT return" : l.type;
  return period ? `${what} for ${period}` : what;
}
