import "server-only";
import { and, eq, inArray, ne, sum } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/actions/result";
import { getDb } from "@/db";
import {
  companies,
  expenses,
  invoiceLineItems,
  invoices,
  reconciliationMatches,
  reimbursementItems,
  reimbursements,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { matchOfCompany } from "@/lib/bank/match-scope";
import { todayIsoDate } from "@/lib/dates";
import {
  canDisallow,
  DISALLOW_MAX_CLAIMS,
  DISALLOW_REASON_MAX,
  DISALLOWABLE_STATUSES,
} from "@/lib/expenses/disallow-rules";
import { homeClaimTaken } from "@/lib/expenses/home-claim";
import { FULL_RATE_MILES, fullRateMilesLeft, vehicleTypeOf } from "@/lib/expenses/mileage";
import { listMileageClaimed, lockMileageClaims } from "@/lib/expenses/mileage-claimed";
import { periodLockError } from "@/lib/period-lock";
import { formatExpenseRef, formatReimbursementRef } from "@/lib/references";
import { rowOfCompany } from "@/lib/tenant-scope";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Ctx = { companyId: string; localUserId: string };

class ClaimError extends Error {}

const CHANGED = "Something changed while you were doing this. Reload the page and try again.";

const disallowSchema = z.object({
  expenseIds: z.array(z.string().uuid()).min(1).max(DISALLOW_MAX_CLAIMS),
  reason: z.string().trim().min(1).max(DISALLOW_REASON_MAX),
});

/**
 * Lock the claims with everything that decides whether they can change: the
 * company's lock date, its mileage, and the reimbursements they are on. Runs
 * are locked before expenses, in the order paying or editing a run does.
 */
async function lockClaims(tx: Tx, companyId: string, expenseIds: string[]) {
  const [company] = await tx
    .select({ entityType: companies.entityType, lockedThrough: companies.booksLockedThrough })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for("share");
  if (company?.entityType !== "limited_company") {
    throw new ClaimError("Only a limited company's claims can be marked as not allowed.");
  }
  await lockMileageClaims(tx, companyId);

  const loadItems = () =>
    tx
      .select({
        expenseId: reimbursementItems.expenseId,
        reimbursementId: reimbursementItems.reimbursementId,
      })
      .from(reimbursementItems)
      .where(
        and(
          inArray(reimbursementItems.expenseId, expenseIds),
          rowOfCompany(reimbursementItems.reimbursementId, reimbursements, companyId),
        ),
      );
  const runIds = [...new Set((await loadItems()).map((i) => i.reimbursementId))];
  const runs =
    runIds.length === 0
      ? []
      : await tx
          .select({
            id: reimbursements.id,
            refNumber: reimbursements.refNumber,
            status: reimbursements.status,
            paidAt: reimbursements.paidAt,
          })
          .from(reimbursements)
          .where(and(inArray(reimbursements.id, runIds), eq(reimbursements.companyId, companyId)))
          .orderBy(reimbursements.id)
          .for("update");
  const claims = await tx
    .select()
    .from(expenses)
    .where(and(inArray(expenses.id, expenseIds), eq(expenses.companyId, companyId)))
    .orderBy(expenses.id)
    .for("update");
  if (claims.length !== expenseIds.length) throw new ClaimError("Expense not found");

  // Read again now nothing can move: a claim may have joined a run in between.
  const runById = new Map(runs.map((r) => [r.id, r]));
  const runOf = new Map(
    (await loadItems()).map((i) => {
      const run = runById.get(i.reimbursementId);
      if (!run) throw new ClaimError(CHANGED);
      return [i.expenseId, run] as const;
    }),
  );
  /** Why the lock date stops this claim changing, if it does. */
  const lockedError = (claim: (typeof claims)[number]) =>
    periodLockError(company.lockedThrough, claim.spentAt, runOf.get(claim.id)?.paidAt);
  return { claims, runOf, lockedError };
}

/** Take claims off a run that hasn't been paid, or remove the run if nothing is left on it. */
async function takeOffRun(tx: Tx, companyId: string, reimbursementId: string, expenseIds: string[]) {
  const onRun = and(
    eq(reimbursementItems.reimbursementId, reimbursementId),
    rowOfCompany(reimbursementItems.reimbursementId, reimbursements, companyId),
  );
  await tx.delete(reimbursementItems).where(and(onRun, inArray(reimbursementItems.expenseId, expenseIds)));
  // A suggested bank payment was for the old total.
  await tx
    .delete(reconciliationMatches)
    .where(and(eq(reconciliationMatches.reimbursementId, reimbursementId), matchOfCompany(companyId)));
  const [left] = await tx
    .select({ totalPence: sum(expenses.amountPence).mapWith(Number) })
    .from(reimbursementItems)
    .innerJoin(
      expenses,
      and(eq(reimbursementItems.expenseId, expenses.id), eq(expenses.companyId, companyId)),
    )
    .where(onRun);
  const totalPence = left?.totalPence ?? null;
  const thisRun = and(
    eq(reimbursements.id, reimbursementId),
    eq(reimbursements.companyId, companyId),
    eq(reimbursements.status, "pending"),
  );
  if (totalPence === null) await tx.delete(reimbursements).where(thisRun);
  else await tx.update(reimbursements).set({ totalPence }).where(thisRun);
  return totalPence;
}

/** Run `work` in a transaction, turning a refusal into an error the page can show. */
async function inTransaction(work: (tx: Tx) => Promise<void>): Promise<ActionResult | null> {
  try {
    await getDb().transaction(work);
    return null;
  } catch (e) {
    if (e instanceof ClaimError) return { ok: false, error: e.message };
    const taken = homeClaimTaken(e);
    if (taken) return { ok: false, error: taken.error };
    throw e;
  }
}

/**
 * Mark claims as not allowed: kept with their receipts, but left out of costs,
 * tax and director's loans. All of them or none. A reimbursement already paid
 * stays as it is, because the money really moved, so the person then owes it back.
 */
export async function disallowClaims(ctx: Ctx, input: unknown): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  const parsed = disallowSchema.safeParse(input);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === "reason")) {
      const reason = `Say why the claim isn't allowed, in ${DISALLOW_REASON_MAX} characters or fewer`;
      return { ok: false, error: FORM_FIELD_ERROR_SUMMARY, fieldErrors: { reason } };
    }
    return { ok: false, error: `Choose between 1 and ${DISALLOW_MAX_CLAIMS} expenses.` };
  }
  const { reason } = parsed.data;
  const ids = [...new Set(parsed.data.expenseIds)];

  type Audit = Omit<Parameters<typeof writeAudit>[0], "companyId" | "actorUserId">;
  const audits: Audit[] = [];
  const failed = await inTransaction(async (tx) => {
    const { claims, runOf, lockedError } = await lockClaims(tx, companyId, ids);

    const recharged = await tx
      .select({ expenseId: invoiceLineItems.expenseId, number: invoices.number })
      .from(invoiceLineItems)
      .innerJoin(invoices, eq(invoiceLineItems.invoiceId, invoices.id))
      .where(
        and(
          inArray(invoiceLineItems.expenseId, ids),
          eq(invoices.companyId, companyId),
          ne(invoices.status, "void"),
        ),
      );
    const linked = await tx
      .select({ expenseId: reconciliationMatches.expenseId })
      .from(reconciliationMatches)
      .where(
        and(
          inArray(reconciliationMatches.expenseId, ids),
          eq(reconciliationMatches.confirmed, true),
          matchOfCompany(companyId),
        ),
      );

    for (const claim of claims) {
      const refuse = (message: string) => {
        throw new ClaimError(
          claims.length === 1 ? message : `${formatExpenseRef(claim.refNumber)}: ${message}`,
        );
      };
      if (claim.status === "disallowed") refuse("This claim is already marked as not allowed.");
      if (claim.status === "in_opening_balance") {
        refuse("This claim is included in your opening balances. Put it back to reimbursable first.");
      }
      if (!canDisallow(claim.status)) {
        refuse("Only an expense someone paid for personally can be marked as not allowed.");
      }
      const invoice = recharged.find((r) => r.expenseId === claim.id);
      if (invoice) {
        refuse(
          `This expense is recharged on invoice ${invoice.number}. Remove it from that invoice first.`,
        );
      }
      if (linked.some((m) => m.expenseId === claim.id)) {
        refuse("This expense is linked to a bank payment. Unlink it first.");
      }
      const locked = lockedError(claim);
      if (locked) refuse(locked);
    }

    const offRun = Map.groupBy(
      claims.filter((c) => runOf.get(c.id)?.status === "pending"),
      (c) => runOf.get(c.id)!,
    );
    for (const [run, theirs] of offRun) {
      const totalPence = await takeOffRun(tx, companyId, run.id, theirs.map((c) => c.id));
      audits.push({
        action: totalPence === null ? "reimbursement.delete" : "reimbursement.update",
        entityType: "reimbursement",
        entityId: run.id,
        meta: {
          reference: formatReimbursementRef(run.refNumber),
          totalPence: totalPence ?? 0,
          claimsNotAllowed: theirs.map((c) => formatExpenseRef(c.refNumber)),
        },
      });
    }

    // Confirmed links were refused above, so these are only suggestions.
    await tx
      .delete(reconciliationMatches)
      .where(and(inArray(reconciliationMatches.expenseId, ids), matchOfCompany(companyId)));

    const changed = await tx
      .update(expenses)
      .set({
        status: "disallowed",
        disallowedFromStatus: expenses.status,
        disallowedAt: new Date(),
        disallowedByUserId: localUserId,
        disallowedReason: reason,
      })
      .where(
        and(
          inArray(expenses.id, ids),
          eq(expenses.companyId, companyId),
          inArray(expenses.status, [...DISALLOWABLE_STATUSES]),
        ),
      )
      .returning({ id: expenses.id });
    if (changed.length !== ids.length) throw new ClaimError(CHANGED);

    for (const claim of claims) {
      const run = runOf.get(claim.id);
      audits.push({
        action: "expense.disallow",
        entityType: "expense",
        entityId: claim.id,
        meta: {
          reference: formatExpenseRef(claim.refNumber),
          amountPence: claim.amountPence,
          from: claim.status,
          reason,
          ...(run ? { reimbursement: formatReimbursementRef(run.refNumber) } : {}),
        },
      });
    }
  });
  if (failed) return failed;

  for (const audit of audits) await writeAudit({ companyId, actorUserId: localUserId, ...audit });
  return { ok: true };
}

/** Put a claim marked as not allowed back to the status it had. */
export async function restoreClaim(ctx: Ctx, expenseId: string): Promise<ActionResult> {
  const { companyId, localUserId } = ctx;
  if (!z.string().uuid().safeParse(expenseId).success) return { ok: false, error: "Expense not found" };

  let meta: Record<string, unknown> = {};
  const failed = await inTransaction(async (tx) => {
    const { claims, lockedError } = await lockClaims(tx, companyId, [expenseId]);
    const claim = claims[0]!;
    if (claim.status !== "disallowed" || !claim.disallowedFromStatus) {
      throw new ClaimError("This claim isn't marked as not allowed.");
    }
    const locked = lockedError(claim);
    if (locked) throw new ClaimError(locked);

    // It was paid for miles at the full rate, and that can't be priced again now.
    const fullRateMiles =
      vehicleTypeOf(claim.vehicleType) === "car_or_van"
        ? (claim.mileageMiles ?? 0) - (claim.lowerRateMiles ?? 0)
        : 0;
    if (fullRateMiles > 0) {
      const left = fullRateMilesLeft(
        await listMileageClaimed(companyId, null, { db: tx }),
        claim.paidByUserId ?? claim.createdByUserId,
        claim.spentAt ?? todayIsoDate(claim.createdAt),
      );
      if (left < Math.min(fullRateMiles, FULL_RATE_MILES)) {
        throw new ClaimError(
          `Other claims have since used the ${FULL_RATE_MILES.toLocaleString("en-GB")} miles at the full rate for that tax year, so this claim can't be restored at the amount it was. Add the journey as a new expense instead.`,
        );
      }
    }

    const restored = await tx
      .update(expenses)
      .set({
        status: claim.disallowedFromStatus,
        disallowedFromStatus: null,
        disallowedAt: null,
        disallowedByUserId: null,
        disallowedReason: null,
      })
      .where(
        and(
          eq(expenses.id, expenseId),
          eq(expenses.companyId, companyId),
          eq(expenses.status, "disallowed"),
        ),
      )
      .returning({ id: expenses.id });
    if (restored.length !== 1) throw new ClaimError(CHANGED);
    meta = {
      reference: formatExpenseRef(claim.refNumber),
      amountPence: claim.amountPence,
      to: claim.disallowedFromStatus,
      reason: claim.disallowedReason,
    };
  });
  if (failed) return failed;

  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: "expense.restore",
    entityType: "expense",
    entityId: expenseId,
    meta,
  });
  return { ok: true, id: expenseId };
}
