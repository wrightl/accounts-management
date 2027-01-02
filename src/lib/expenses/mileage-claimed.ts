import "server-only";
import { and, asc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, expenses, users } from "@/db/schema";
import { expenseCountsAsCost } from "@/lib/expenses/accounts-scope";
import type { MileageClaimed } from "@/lib/expenses/mileage";

type Db = Pick<ReturnType<typeof getDb>, "select">;
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/**
 * Whose miles a claim with nobody named as the payer counts towards, when it
 * is a sole trader's: the owner's. Null for a limited company, where it is
 * whoever recorded the claim.
 */
export async function mileageOwnerId(companyId: string): Promise<string | null> {
  const db = getDb();
  const [company] = await db
    .select({ entityType: companies.entityType, ownerUserId: companies.ownerUserId })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (company?.entityType !== "sole_trader") return null;
  if (company.ownerUserId) return company.ownerUserId;
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.role, "admin")))
    .orderBy(asc(users.createdAt))
    .limit(1);
  return admin?.id ?? null;
}

/**
 * Car and van miles claimed at the full rate, by person and tax year. Miles
 * already at the lower rate are left out, so the order claims are entered,
 * changed or deleted in never uses the 10,000 miles up twice. Pending claims
 * are left out too: approving one prices it again (approvePendingExpense).
 */
export async function listMileageClaimed(
  companyId: string,
  ownerId: string | null,
  opts: { excludeExpenseId?: string; db?: Db } = {},
): Promise<MileageClaimed[]> {
  const driver = sql<string | null>`coalesce(${expenses.paidByUserId}, ${ownerId}::uuid, ${expenses.createdByUserId})`;
  // Three months and five days back from 6 April is 1 January.
  const taxYear = sql<number>`extract(year from (
    coalesce(${expenses.spentAt}, (${expenses.createdAt} at time zone 'Europe/London')::date)
    - interval '3 months' - interval '5 days'
  ))::int`;
  const rows = await (opts.db ?? getDb())
    .select({
      driverId: driver.as("driver_id"),
      taxYear: taxYear.as("tax_year"),
      miles: sql<number>`sum(${expenses.mileageMiles} - coalesce(${expenses.lowerRateMiles}, 0))::int`,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.companyId, companyId),
        gt(expenses.mileageMiles, 0),
        expenseCountsAsCost,
        or(isNull(expenses.vehicleType), eq(expenses.vehicleType, "car_or_van")),
        opts.excludeExpenseId ? ne(expenses.id, opts.excludeExpenseId) : undefined,
      ),
    )
    .groupBy(sql`1`, sql`2`);
  return rows;
}

/** Hold until the transaction ends, so two claims can't both use the last full rate miles. */
export async function lockMileageClaims(tx: Tx, companyId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`mileage:${companyId}`}))`);
}
