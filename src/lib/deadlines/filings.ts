import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { deadlineFilings } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { isDeadlineKind } from "@/lib/deadlines/calc";
import type { ActionResult } from "@/actions/result";
import { getStoredItsa } from "@/lib/hmrc/itsa";
import { getStoredVatObligations } from "@/lib/hmrc/vat-obligations";

/** Why a deadline reference is invalid, or null when it is fine. */
export function deadlineRefError(kind: string, dueDate: string): string | null {
  if (!isDeadlineKind(kind)) return "Unknown deadline";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return "Invalid due date";
  return null;
}

/**
 * Mark a deadline as filed or paid, or put it back on the to-do list.
 * Shared by the web actions and the mobile API; callers handle authz and audit.
 */
export async function setDeadlineDone(
  ctx: { companyId: string; localUserId: string },
  kind: string,
  dueDate: string,
  done: boolean,
): Promise<ActionResult> {
  const invalid = deadlineRefError(kind, dueDate);
  if (invalid) return { ok: false, error: invalid };
  const { companyId, localUserId } = ctx;
  const db = getDb();
  if (done) {
    await db
      .insert(deadlineFilings)
      .values({ companyId, kind, dueDate, filedOn: todayIsoDate(), filedByUserId: localUserId })
      .onConflictDoNothing();
  } else {
    if (kind === "vat_return") {
      // HMRC's own record wins: a return it has received can't go back on the list.
      const stored = await getStoredVatObligations(companyId);
      if (stored?.obligations.some((o) => o.dueDate === dueDate && o.status === "fulfilled")) {
        return { ok: false, error: "HMRC has received this VAT return, so it stays done." };
      }
    }
    if (kind === "itsa_quarterly" || kind === "self_assessment") {
      const stored = await getStoredItsa(companyId);
      const want = kind === "itsa_quarterly" ? "quarterly" : "final_declaration";
      if (stored?.obligations.some((o) => o.kind === want && o.dueDate === dueDate && o.status === "fulfilled")) {
        return { ok: false, error: "HMRC has received this, so it stays done." };
      }
    }
    await db
      .delete(deadlineFilings)
      .where(
        and(
          eq(deadlineFilings.companyId, companyId),
          eq(deadlineFilings.kind, kind),
          eq(deadlineFilings.dueDate, dueDate),
        ),
      );
  }
  return { ok: true };
}
