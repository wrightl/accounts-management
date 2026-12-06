"use server";

import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { isUuid } from "@/lib/labels/params";
import { mutate, mutateWide } from "@/lib/mutate";
import {
  CategoryRuleError,
  declineCategoryRuleForTransaction,
  deleteCategoryRule,
  getCategoryRuleOffer,
  saveCategoryRuleFromTransaction,
  updateCategoryRule,
  type CategoryRuleOffer,
} from "@/lib/bank/category-rules";
import type { ActionResult } from "@/actions/result";

const PATHS = ["/transactions", "/settings/category-rules"];
/** Changed payment ids kept in the audit entry, so a big rule can still be traced. */
const AUDIT_IDS = 500;

function isId(value: unknown): value is string {
  return typeof value === "string" && isUuid(value);
}

function failure(err: unknown): { ok: false; error: string } {
  if (err instanceof CategoryRuleError) return { ok: false, error: err.message };
  throw err;
}

/** After a category change: whether to offer a rule for the payment's payee. */
export async function getCategoryRuleOfferAction(
  transactionId: unknown,
): Promise<{ ok: true; offer: CategoryRuleOffer | null } | { ok: false; error: string }> {
  if (!isId(transactionId)) return { ok: false, error: "We don't know that payment." };
  const authz = await requireActionPermission("accounts:write");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) return { ok: false, error: "Complete onboarding first." };
  return { ok: true, offer: await getCategoryRuleOffer(authz.user.companyId, transactionId) };
}

/** "Yes": always put this payee in this category, now and for new payments. */
export async function saveCategoryRuleAction(
  transactionId: unknown,
): Promise<{ ok: true; id: string; changed: number; skippedLocked: number } | { ok: false; error: string }> {
  if (!isId(transactionId)) return { ok: false, error: "We don't know that payment." };
  return mutateWide("accounts:write", async ({ companyId, localUserId }) => {
    try {
      const saved = await saveCategoryRuleFromTransaction(companyId, localUserId, transactionId);
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.category_rule.save",
        entityType: "category_rule",
        entityId: saved.ruleId,
        meta: {
          payeeKey: saved.payeeKey,
          category: saved.category,
          fromTransactionId: transactionId,
          changed: saved.changedIds.length,
          changedIds: saved.changedIds.slice(0, AUDIT_IDS),
          skippedLocked: saved.skippedLocked,
        },
      });
      return {
        ok: true as const,
        id: saved.ruleId,
        changed: saved.changedIds.length,
        skippedLocked: saved.skippedLocked,
      };
    } catch (err) {
      return failure(err);
    }
  }, { paths: PATHS });
}

/** "Not for this payee": stop offering a rule for it. */
export async function declineCategoryRuleAction(transactionId: unknown): Promise<ActionResult> {
  if (!isId(transactionId)) return { ok: false, error: "We don't know that payment." };
  return mutate("accounts:write", async ({ companyId, localUserId }) => {
    try {
      const { ruleId, payeeKey } = await declineCategoryRuleForTransaction(
        companyId,
        localUserId,
        transactionId,
      );
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.category_rule.decline",
        entityType: "category_rule",
        entityId: ruleId,
        meta: { payeeKey },
      });
      return { ok: true, id: ruleId };
    } catch (err) {
      return failure(err);
    }
  }, { paths: PATHS });
}

/** Change which category a rule uses. New payments follow it. */
export async function updateCategoryRuleAction(ruleId: unknown, category: unknown): Promise<ActionResult> {
  if (!isId(ruleId)) return { ok: false, error: "That rule doesn't exist." };
  if (typeof category !== "string" || !category.trim()) return { ok: false, error: "Choose a category." };
  return mutate("accounts:write", async ({ companyId, localUserId }) => {
    try {
      const updated = await updateCategoryRule(companyId, ruleId, category.trim().slice(0, 120));
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.category_rule.update",
        entityType: "category_rule",
        entityId: ruleId,
        meta: { category: updated.category },
      });
      return { ok: true, id: ruleId };
    } catch (err) {
      return failure(err);
    }
  }, { paths: PATHS });
}

/** Remove a rule, or a "Not for this payee". Payments keep their categories. */
export async function deleteCategoryRuleAction(ruleId: unknown): Promise<ActionResult> {
  if (!isId(ruleId)) return { ok: false, error: "That rule doesn't exist." };
  return mutate("accounts:write", async ({ companyId }) => {
    const deleted = await deleteCategoryRule(companyId, ruleId);
    return deleted ? { ok: true, id: ruleId } : { ok: false, error: "That rule doesn't exist." };
  }, {
    audit: { action: "bank.category_rule.delete", entityType: "category_rule", entityId: ruleId },
    paths: PATHS,
  });
}
