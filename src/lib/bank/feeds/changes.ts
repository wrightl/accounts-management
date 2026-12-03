import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { bankTransactions, reconciliationMatches, type BankRevision } from "@/db/schema";
import { isDateLocked } from "@/lib/period-lock";
import { getBooksLockedThrough } from "@/lib/period-lock-queries";
import { bankTransactionOfCompany } from "@/lib/tenant-scope";
import type { ParsedBankRow } from "@/lib/bank/types";

export interface FeedChangeCounts {
  /** Rows brought into line with the bank's version. */
  updated: number;
  /** Already the same as the bank's version. */
  unchanged: number;
  /** Reconciled or in a locked period: left alone and flagged for review. */
  changedForReview: number;
  /** Changes to rows Alfa never had; the caller imports these as new rows. */
  missing: ParsedBankRow[];
}

/** The row has a confirmed reconciliation, so its figures stay as they are. */
const confirmedMatch = sql`exists (
  select 1 from reconciliation_matches m
  where m.bank_transaction_id = ${bankTransactions.id} and m.confirmed = true
)`;

function sameAsBank(
  stored: { bookedAt: string; amountPence: number; counterparty: string | null; reference: string | null; description: string | null },
  row: ParsedBankRow,
): boolean {
  return (
    stored.bookedAt === row.bookedAt &&
    stored.amountPence === row.amountPence &&
    stored.counterparty === row.counterparty &&
    stored.reference === row.reference &&
    stored.description === row.description
  );
}

/**
 * Apply transactions the bank changed after sending them. A row nobody has
 * reconciled, outside the locked period, takes the bank's date, amount and
 * wording; its category, tags and notes stay. A reconciled or locked row
 * keeps its figures, since accounts may already rely on them, and the bank's
 * version is stored beside it for someone to review. Unconfirmed match
 * suggestions on an updated row are dropped so they're worked out again.
 */
export async function applyFeedChanges(
  companyId: string,
  bankAccountId: string,
  rows: ParsedBankRow[],
  now: Date = new Date(),
): Promise<FeedChangeCounts> {
  const counts: FeedChangeCounts = { updated: 0, unchanged: 0, changedForReview: 0, missing: [] };
  if (rows.length === 0) return counts;
  const db = getDb();
  const lockedThrough = await getBooksLockedThrough(companyId);

  for (const row of rows) {
    if (row.skipReason) continue;
    const [stored] = await db
      .select({
        id: bankTransactions.id,
        bookedAt: bankTransactions.bookedAt,
        amountPence: bankTransactions.amountPence,
        counterparty: bankTransactions.counterparty,
        reference: bankTransactions.reference,
        description: bankTransactions.description,
      })
      .from(bankTransactions)
      .where(
        and(
          eq(bankTransactions.bankAccountId, bankAccountId),
          eq(bankTransactions.externalId, row.externalId),
          bankTransactionOfCompany(bankTransactions.id, companyId),
        ),
      )
      .limit(1);
    if (!stored) {
      counts.missing.push(row);
      continue;
    }
    if (sameAsBank(stored, row)) {
      counts.unchanged++;
      continue;
    }

    const scope = and(eq(bankTransactions.id, stored.id), bankTransactionOfCompany(bankTransactions.id, companyId));
    const locked = isDateLocked(stored.bookedAt, lockedThrough) || isDateLocked(row.bookedAt, lockedThrough);
    if (!locked) {
      // Checked in the same statement, so a match confirmed meanwhile still wins.
      const updated = await db
        .update(bankTransactions)
        .set({
          bookedAt: row.bookedAt,
          amountPence: row.amountPence,
          counterparty: row.counterparty,
          reference: row.reference,
          description: row.description,
          raw: row.raw,
          bankRevision: null,
        })
        .where(and(scope, sql`not ${confirmedMatch}`))
        .returning({ id: bankTransactions.id });
      if (updated.length > 0) {
        await dropSuggestions(companyId, stored.id);
        counts.updated++;
        continue;
      }
    }

    const revision: BankRevision = {
      bookedAt: row.bookedAt,
      amountPence: row.amountPence,
      counterparty: row.counterparty,
      reference: row.reference,
      description: row.description,
      receivedAt: now.toISOString(),
    };
    await db.update(bankTransactions).set({ bankRevision: revision }).where(scope);
    counts.changedForReview++;
  }
  return counts;
}

/**
 * Flag rows the bank withdrew, among the given Alfa accounts. They're never
 * removed here: a withdrawn row may be reconciled or already in the
 * accounts, so someone decides. Returns how many rows were flagged.
 */
export async function flagWithdrawn(
  companyId: string,
  bankAccountIds: string[],
  externalIds: string[],
  now: Date = new Date(),
): Promise<number> {
  if (bankAccountIds.length === 0 || externalIds.length === 0) return 0;
  const revision: BankRevision = { withdrawn: true, receivedAt: now.toISOString() };
  const flagged = await getDb()
    .update(bankTransactions)
    .set({ bankRevision: revision })
    .where(
      and(
        inArray(bankTransactions.bankAccountId, bankAccountIds),
        inArray(bankTransactions.externalId, externalIds),
        bankTransactionOfCompany(bankTransactions.id, companyId),
      ),
    )
    .returning({ id: bankTransactions.id });
  return flagged.length;
}

/**
 * Take the bank's version of a flagged row: its new values, or for a row the
 * bank withdrew, removing it. Refused while the row is reconciled or a date
 * it touches is in the locked period.
 */
export async function acceptBankRevision(
  companyId: string,
  bankTransactionId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const scope = and(eq(bankTransactions.id, bankTransactionId), bankTransactionOfCompany(bankTransactions.id, companyId));
  const [row] = await db
    .select({ bookedAt: bankTransactions.bookedAt, revision: bankTransactions.bankRevision })
    .from(bankTransactions)
    .where(scope)
    .limit(1);
  if (!row) return { ok: false, error: "Transaction not found" };
  const revision = row.revision;
  if (!revision) return { ok: true };

  const lockedThrough = await getBooksLockedThrough(companyId);
  const newDate = revision.withdrawn ? null : revision.bookedAt;
  if (isDateLocked(row.bookedAt, lockedThrough) || isDateLocked(newDate, lockedThrough)) {
    return { ok: false, error: "This is in the locked period. Move the lock date first, or keep Alfa's version." };
  }
  if (revision.withdrawn) {
    const removed = await db
      .delete(bankTransactions)
      .where(and(scope, sql`not ${confirmedMatch}`))
      .returning({ id: bankTransactions.id });
    if (removed.length === 0) {
      return { ok: false, error: "This is reconciled. Undo the match first, then remove it." };
    }
    return { ok: true };
  }
  const updated = await db
    .update(bankTransactions)
    .set({
      bookedAt: revision.bookedAt,
      amountPence: revision.amountPence,
      counterparty: revision.counterparty,
      reference: revision.reference,
      description: revision.description,
      bankRevision: null,
    })
    .where(and(scope, sql`not ${confirmedMatch}`))
    .returning({ id: bankTransactions.id });
  if (updated.length === 0) {
    return { ok: false, error: "This is reconciled. Undo the match first, then take the bank's version." };
  }
  await dropSuggestions(companyId, bankTransactionId);
  return { ok: true };
}

/** Unconfirmed match suggestions made against the old figures. */
async function dropSuggestions(companyId: string, bankTransactionId: string): Promise<void> {
  await getDb()
    .delete(reconciliationMatches)
    .where(
      and(
        eq(reconciliationMatches.bankTransactionId, bankTransactionId),
        eq(reconciliationMatches.confirmed, false),
        bankTransactionOfCompany(reconciliationMatches.bankTransactionId, companyId),
      ),
    );
}

/** Keep Alfa's version of a flagged row and stop flagging it. */
export async function keepAlfaVersion(companyId: string, bankTransactionId: string): Promise<boolean> {
  const rows = await getDb()
    .update(bankTransactions)
    .set({ bankRevision: null })
    .where(
      and(
        eq(bankTransactions.id, bankTransactionId),
        bankTransactionOfCompany(bankTransactions.id, companyId),
        sql`${bankTransactions.bankRevision} is not null`,
      ),
    )
    .returning({ id: bankTransactions.id });
  return rows.length > 0;
}

