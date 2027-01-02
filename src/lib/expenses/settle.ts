import "server-only";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/actions/result";
import { getDb } from "@/db";
import {
  companies,
  directorLoanEntries,
  expenses,
  reconciliationMatches,
  reimbursementItems,
  reimbursements,
  users,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { matchOfCompany } from "@/lib/bank/match-scope";
import { formatIsoDateUk } from "@/lib/dates";
import { formatExpenseRef } from "@/lib/references";
import { rowOfCompany } from "@/lib/tenant-scope";

type Ctx = { companyId: string; localUserId: string };

/** How many claims can be settled in one go, and are listed at a time. */
export const SETTLE_MAX_CLAIMS = 500;

class SettleError extends Error {}

const CHANGED = "Something changed while you were doing this. Reload the page and try again.";

export type OldClaim = {
  id: string;
  reference: string;
  description: string;
  spentAt: string;
  amountPence: number;
  personId: string;
  personName: string;
  /** Whether an opening loan balance was entered for this person. */
  hasOpeningBalance: boolean;
  /** The unpaid reimbursement it is on, which it has to come off first. */
  reimbursementId: string | null;
};

/**
 * Claims still shown as owed although they are dated on or before the opening
 * balances, whose loan balances may already include them.
 */
export async function listClaimsBeforeOpening(
  companyId: string,
  asAt: string | null,
): Promise<OldClaim[]> {
  if (!asAt) return [];
  const db = getDb();
  const [rows, openings] = await Promise.all([
    db
      .select({
        id: expenses.id,
        refNumber: expenses.refNumber,
        description: expenses.description,
        spentAt: expenses.spentAt,
        amountPence: expenses.amountPence,
        personId: users.id,
        name: users.name,
        email: users.email,
        reimbursementId: reimbursements.id,
      })
      .from(expenses)
      .innerJoin(users, eq(expenses.paidByUserId, users.id))
      .leftJoin(reimbursementItems, eq(reimbursementItems.expenseId, expenses.id))
      .leftJoin(
        reimbursements,
        and(
          eq(reimbursements.id, reimbursementItems.reimbursementId),
          eq(reimbursements.companyId, companyId),
        ),
      )
      .where(
        and(
          eq(expenses.companyId, companyId),
          eq(expenses.status, "reimbursable"),
          lte(expenses.spentAt, asAt),
        ),
      )
      .orderBy(asc(users.name), asc(users.id), asc(expenses.spentAt), asc(expenses.refNumber))
      .limit(SETTLE_MAX_CLAIMS),
    db
      .select({ userId: directorLoanEntries.directorUserId })
      .from(directorLoanEntries)
      .where(
        and(eq(directorLoanEntries.companyId, companyId), eq(directorLoanEntries.kind, "opening")),
      ),
  ]);
  const withOpening = new Set(openings.map((o) => o.userId));
  return rows.map((r) => ({
    id: r.id,
    reference: formatExpenseRef(r.refNumber),
    description: r.description,
    spentAt: r.spentAt!,
    amountPence: r.amountPence,
    personId: r.personId,
    personName: r.name || r.email,
    hasOpeningBalance: withOpening.has(r.personId),
    reimbursementId: r.reimbursementId,
  }));
}

/**
 * Mark unpaid claims as already included in the opening balances: still a cost
 * in their own year, but no longer owed on their own. All of them or none.
 * Allowed in a locked period, because no year's figures change.
 *
 * Deliberately allowed for someone with no opening balance: a balance of nil
 * isn't stored, so it can't be told apart from one nobody entered, and a nil
 * balance can already include their claims. The list leaves those unticked, with
 * a note, so settling them is the person's own decision.
 */
export async function settleClaims(ctx: Ctx, input: unknown): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const parsed = z.array(z.string().uuid()).min(1).max(SETTLE_MAX_CLAIMS).safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: `Choose between 1 and ${SETTLE_MAX_CLAIMS} claims.` };
  }
  const ids = [...new Set(parsed.data)];

  let settled: { id: string; refNumber: number; amountPence: number }[] = [];
  let asAt = "";
  try {
    await getDb().transaction(async (tx) => {
      // Held until the claims are saved, so the opening balances can't move away from them.
      const [company] = await tx
        .select({ entityType: companies.entityType, asAt: companies.openingBalancesAsAt })
        .from(companies)
        .where(eq(companies.id, companyId))
        .for("share");
      if (company?.entityType !== "limited_company") {
        throw new SettleError("Only a limited company has opening director's loan balances.");
      }
      if (!company.asAt) throw new SettleError("Set the opening balances first.");
      asAt = company.asAt;

      // Adding a claim to a reimbursement locks it too, so none can join one from here on.
      await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(and(inArray(expenses.id, ids), eq(expenses.companyId, companyId)))
        .orderBy(expenses.id)
        .for("update");
      const [onRun] = await tx
        .select({ refNumber: expenses.refNumber })
        .from(reimbursementItems)
        .innerJoin(
          expenses,
          and(eq(reimbursementItems.expenseId, expenses.id), eq(expenses.companyId, companyId)),
        )
        .where(
          and(
            inArray(reimbursementItems.expenseId, ids),
            rowOfCompany(reimbursementItems.reimbursementId, reimbursements, companyId),
          ),
        )
        .limit(1);
      if (onRun) {
        throw new SettleError(
          `${formatExpenseRef(onRun.refNumber)} is on a reimbursement. Take it off that first.`,
        );
      }

      settled = await tx
        .update(expenses)
        .set({ status: "in_opening_balance" })
        .where(
          and(
            inArray(expenses.id, ids),
            eq(expenses.companyId, companyId),
            eq(expenses.status, "reimbursable"),
            isNotNull(expenses.paidByUserId),
            lte(expenses.spentAt, asAt),
          ),
        )
        .returning({
          id: expenses.id,
          refNumber: expenses.refNumber,
          amountPence: expenses.amountPence,
        });
      if (settled.length !== ids.length) throw new SettleError(CHANGED);

      // Only suggestions: a claim someone paid for personally is never linked to a bank payment.
      await tx
        .delete(reconciliationMatches)
        .where(
          and(
            inArray(reconciliationMatches.expenseId, ids),
            eq(reconciliationMatches.confirmed, false),
            matchOfCompany(companyId),
          ),
        );
    });
  } catch (e) {
    if (e instanceof SettleError) return { ok: false, error: e.message };
    throw e;
  }

  for (const claim of settled) {
    await writeAudit({
      companyId,
      actorUserId: localUserId,
      action: "expense.settle",
      entityType: "expense",
      entityId: claim.id,
      meta: {
        reference: formatExpenseRef(claim.refNumber),
        amountPence: claim.amountPence,
        openingBalances: formatIsoDateUk(asAt),
      },
    });
  }
  return { ok: true };
}

/** Put one settled claim back to being owed, when it wasn't in the opening balances after all. */
export async function unsettleClaim(ctx: Ctx, expenseId: string): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  if (!z.string().uuid().safeParse(expenseId).success) return { ok: false, error: "Expense not found" };
  const [claim] = await getDb()
    .update(expenses)
    .set({ status: "reimbursable" })
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(expenses.companyId, companyId),
        eq(expenses.status, "in_opening_balance"),
      ),
    )
    .returning({ refNumber: expenses.refNumber, amountPence: expenses.amountPence });
  if (!claim) return { ok: false, error: "This claim isn't marked as included in your opening balances." };
  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: "expense.unsettle",
    entityType: "expense",
    entityId: expenseId,
    meta: { reference: formatExpenseRef(claim.refNumber), amountPence: claim.amountPence },
  });
  return { ok: true, id: expenseId };
}
