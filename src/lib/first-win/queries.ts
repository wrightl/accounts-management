import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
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
