import "server-only";
import { and, count, eq, exists, inArray, sql } from "drizzle-orm";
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
 * Records the first win of a bank path, only if the company has bank
 * payments: the check is in the same statement as the insert, so the button
 * being disabled in the page isn't what stops it. Returns whether it was recorded.
 */
export async function recordBankFirstWin(params: {
  companyId: string;
  localUserId: string;
  path: string;
}): Promise<boolean> {
  const { companyId, localUserId, path } = params;
  const db = getDb();
  const inserted = await db
    .insert(auditLog)
    .select(
      db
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
            exists(
              db
                .select({ one: sql`1` })
                .from(bankTransactions)
                .where(rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId)),
            ),
          ),
        ),
    )
    .returning({ id: auditLog.id });
  return inserted.length > 0;
}
