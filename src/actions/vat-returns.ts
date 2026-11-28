"use server";

import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { vatReturnPreparations } from "@/db/schema";
import { mutate, mutateWide } from "@/lib/mutate";
import { hmrcClientContext } from "@/lib/hmrc/request-context";
import { HmrcNotConnectedError } from "@/lib/hmrc/connections";
import { HmrcNotConfiguredError } from "@/lib/hmrc/config";
import { submitVatReturn } from "@/lib/vat-return/submit";
import type { VatBoxes } from "@/lib/vat-return/calc";
import type { ActionResult } from "@/actions/result";
import { findVatReturnPeriod } from "@/lib/vat-return/periods";
import { addCorrections, getVatReturnForFiling, removeCorrections } from "@/lib/vat-return/filing";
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
      const result = await getVatReturnForFiling(companyId, period);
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
      if (period.status === "filed") return { ok: false, error: "This return has already been filed." };
      const removed = await getDb()
        .delete(vatReturnPreparations)
        .where(
          and(
            eq(vatReturnPreparations.companyId, companyId),
            eq(vatReturnPreparations.periodStart, period.periodStart),
            eq(vatReturnPreparations.periodEnd, period.periodEnd),
          ),
        )
        .returning({ id: vatReturnPreparations.id });
      // Nothing to take back: say so, and leave the audit log alone.
      if (removed.length === 0) return { ok: false, error: "This return isn't marked as prepared." };
      return { ok: true };
    },
    {
      audit: { action: "vat_return.unprepared", entityType: "vat_return", meta: { period: slug } },
      paths: ["/vat-returns", `/vat-returns/${slug}`],
    },
  );
}

/**
 * Carry the errors on earlier filed returns into this one (PR 6), within
 * HMRC's limit. Whoever can prepare a return can do this; an admin still
 * checks the boxes before submitting.
 */
export async function includeVatCorrections(slug: string): Promise<ActionResult> {
  return mutate(
    "tax:prepare",
    async ({ companyId, localUserId }) => {
      const period = await findVatReturnPeriod(companyId, slug);
      if (!period) return { ok: false, error: "That VAT period wasn't found." };
      const result = await addCorrections(companyId, localUserId, period);
      return result.ok ? { ok: true } : result;
    },
    {
      audit: { action: "vat_return.corrections_added", entityType: "vat_return", meta: { period: slug } },
      paths: ["/vat-returns", `/vat-returns/${slug}`],
    },
  );
}

/** Take the corrections back out of a return before it is submitted. */
export async function removeVatCorrections(slug: string): Promise<ActionResult> {
  return mutate(
    "tax:prepare",
    async ({ companyId }) => {
      const period = await findVatReturnPeriod(companyId, slug);
      if (!period) return { ok: false, error: "That VAT period wasn't found." };
      const result = await removeCorrections(companyId, period);
      return result.ok ? { ok: true } : result;
    },
    {
      audit: { action: "vat_return.corrections_removed", entityType: "vat_return", meta: { period: slug } },
      paths: ["/vat-returns", `/vat-returns/${slug}`],
    },
  );
}

const BOX_KEYS: Array<keyof VatBoxes> = [
  "vatDueSales",
  "vatDueAcquisitions",
  "totalVatDue",
  "vatReclaimedCurrPeriod",
  "netVatDue",
  "totalValueSalesExVAT",
  "totalValuePurchasesExVAT",
  "totalValueGoodsSuppliedExVAT",
  "totalAcquisitionsExVAT",
];

/**
 * Submit a VAT return to HMRC as an admin. `expectedBoxes` are the figures the
 * admin was shown when they made the declaration; the server works them out
 * again and refuses if anything moved. HMRC's answer is audited by
 * recordTaxSubmission.
 */
export async function submitVatReturnAction(
  slug: string,
  expectedBoxes: VatBoxes,
  declared: boolean,
): Promise<{ ok: true; receiptId: string } | { ok: false; error: string }> {
  const boxes = {} as VatBoxes;
  for (const key of BOX_KEYS) {
    const v = (expectedBoxes as unknown as Record<string, unknown>)?.[key];
    if (typeof v !== "number" || !Number.isFinite(v)) return { ok: false, error: "Check the return again before submitting." };
    boxes[key] = v;
  }
  return mutateWide(
    "tax:submit",
    async ({ companyId, localUserId }) => {
      try {
        const result = await submitVatReturn({
          companyId,
          userId: localUserId,
          slug,
          declared: declared === true,
          expectedBoxes: boxes,
          fraud: await hmrcClientContext(localUserId),
        });
        return result.ok ? { ok: true as const, receiptId: result.receiptId } : { ok: false as const, error: result.error };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError || e instanceof HmrcNotConfiguredError) {
          return { ok: false as const, error: e.message };
        }
        throw e;
      }
    },
    { paths: ["/vat-returns", `/vat-returns/${slug}`, "/deadlines", "/reports"] },
  );
}
