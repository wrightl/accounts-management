"use server";

import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { vatReturnPreparations } from "@/db/schema";
import { mutate } from "@/lib/mutate";
import type { ActionResult } from "@/actions/result";
import { findVatReturnPeriod } from "@/lib/vat-return/periods";
import { getVatReturn } from "@/lib/vat-return/queries";
import { vatReturnBlockers } from "@/lib/vat-return/review";

const NOTE_MAX = 2000;

/**
 * Mark a VAT return as prepared: the boxes are worked out again here and
 * stored, so whoever submits can see whether anything changed since. Admins,
 * co-founders and the accountant can prepare; only admins will submit (PR 4).
 */
export async function prepareVatReturn(slug: string, note: string): Promise<ActionResult> {
  const trimmed = note.trim().slice(0, NOTE_MAX) || null;
  return mutate(
    "tax:prepare",
    async ({ companyId, localUserId }) => {
      const period = await findVatReturnPeriod(companyId, slug);
      if (!period) return { ok: false, error: "That VAT period wasn't found." };
      if (period.status === "filed") return { ok: false, error: "This return has already been filed." };
      if (period.status === "in_progress") {
        return { ok: false, error: "This period hasn't ended yet, so the return can't be prepared." };
      }
      const result = await getVatReturn(companyId, period);
      if (!result.ok) return { ok: false, error: "Alfa can't work out this return for your VAT scheme yet." };
      const blockers = vatReturnBlockers(result);
      if (blockers.length) return { ok: false, error: blockers[0]! };

      const values = {
        periodKey: period.periodKey,
        boxes: { ...result.boxes },
        note: trimmed,
        preparedByUserId: localUserId,
        preparedAt: new Date(),
      };
      await getDb()
        .insert(vatReturnPreparations)
        .values({ companyId, periodStart: period.periodStart, periodEnd: period.periodEnd, ...values })
        .onConflictDoUpdate({
          target: [vatReturnPreparations.companyId, vatReturnPreparations.periodStart, vatReturnPreparations.periodEnd],
          set: values,
        });
      return { ok: true };
    },
    {
      audit: { action: "vat_return.prepared", entityType: "vat_return", meta: { period: slug } },
      paths: ["/vat-returns", `/vat-returns/${slug}`],
    },
  );
}

/** Take a return back from prepared, for example to correct something first. */
export async function clearVatReturnPreparation(slug: string): Promise<ActionResult> {
  return mutate(
    "tax:prepare",
    async ({ companyId }) => {
      const period = await findVatReturnPeriod(companyId, slug);
      if (!period) return { ok: false, error: "That VAT period wasn't found." };
      await getDb()
        .delete(vatReturnPreparations)
        .where(
          and(
            eq(vatReturnPreparations.companyId, companyId),
            eq(vatReturnPreparations.periodStart, period.periodStart),
            eq(vatReturnPreparations.periodEnd, period.periodEnd),
          ),
        );
      return { ok: true };
    },
    {
      audit: { action: "vat_return.unprepared", entityType: "vat_return", meta: { period: slug } },
      paths: ["/vat-returns", `/vat-returns/${slug}`],
    },
  );
}
