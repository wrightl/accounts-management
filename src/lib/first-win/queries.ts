import "server-only";
import { and, count, eq, exists, inArray, notExists, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLog, bankAccounts, bankTransactions, companies, companyMemberships } from "@/db/schema";
import { rowOfCompany } from "@/lib/tenant-scope";
import { FIRST_WIN_OFFER_DAYS } from "@/lib/first-win/paths";

/** Audit actions that mean the person has had their first win, or chose to skip it. */
export const FIRST_WIN_ACTIONS = ["onboarding.first_win", "onboarding.first_win_skipped"] as const;

/** Whether the company has had its first win or skipped it. */
export async function firstWinSettled(companyId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(auditLog)
    .where(and(eq(auditLog.companyId, companyId), inArray(auditLog.action, [...FIRST_WIN_ACTIONS])));
  return (row?.n ?? 0) > 0;
}

/** How many bank payments the company has brought in, from a feed or a statement. */
export async function bankPaymentCount(companyId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(bankTransactions)
    .where(rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId));
  return row?.n ?? 0;
}

/** Whether anyone in the company has the accountant role, including an invite not yet accepted. */
export async function hasAccountant(companyId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(companyMemberships)
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.role, "accountant")));
  return (row?.n ?? 0) > 0;
}

/** Whether the company was set up recently enough for the first step to still be offered. */
export async function isNewCompany(companyId: string, now: Date = new Date()): Promise<boolean> {
  const [row] = await getDb()
    .select({ createdAt: companies.createdAt })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!row) return false;
  return now.getTime() - row.createdAt.getTime() < FIRST_WIN_OFFER_DAYS * 24 * 60 * 60 * 1000;
}

/** Whether to offer the first step: a new company that hasn't had its first win or skipped it. */
export async function offerFirstWin(companyId: string): Promise<boolean> {
  const [fresh, settled] = await Promise.all([isNewCompany(companyId), firstWinSettled(companyId)]);
  return fresh && !settled;
}

/**
 * Records the first win of a bank path, once per company and only if the
 * company has bank payments. Both checks are in the insert itself, made under
 * a lock on the company's row, so a double click or two tabs finishing
 * together write one row, and the button being disabled in the page isn't
 * what stops it.
 *
 * Returns "recorded", "already" when a first win was recorded before, or
 * "no_payments" when there is nothing from the bank yet.
 */
export async function recordBankFirstWin(params: {
  companyId: string;
  localUserId: string;
  path: string;
}): Promise<"recorded" | "already" | "no_payments"> {
  const { companyId, localUserId, path } = params;
  return getDb().transaction(async (tx) => {
    // Waits for any other finish for this company, so the check below sees its row.
    const [company] = await tx
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.id, companyId))
      .for("update");
    if (!company) return "no_payments";
    const alreadyWon = tx
      .select({ one: sql`1` })
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "onboarding.first_win")));
    const inserted = await tx
      .insert(auditLog)
      .select(
        tx
          .select({
            id: sql`gen_random_uuid()`.as("id"),
            companyId: sql`${companyId}::uuid`.as("company_id"),
            actorUserId: sql`${localUserId}::uuid`.as("actor_user_id"),
            action: sql`'onboarding.first_win'`.as("action"),
            entityType: sql`'company'`.as("entity_type"),
            entityId: sql`${companyId}`.as("entity_id"),
            meta: sql`${JSON.stringify({ path })}::jsonb`.as("meta"),
            createdAt: sql`now()`.as("created_at"),
          })
          .from(companies)
          .where(
            and(
              eq(companies.id, companyId),
              notExists(alreadyWon),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(bankTransactions)
                  .where(rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId)),
              ),
            ),
          ),
      )
      .returning({ id: auditLog.id });
    if (inserted.length > 0) return "recorded";
    const [won] = await alreadyWon.limit(1);
    return won ? "already" : "no_payments";
  });
}
