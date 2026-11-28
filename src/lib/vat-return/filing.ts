import "server-only";
import { and, eq, isNull, sum } from "drizzle-orm";
import { getDb } from "@/db";
import { vatReturnCorrections } from "@/db/schema";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import { getHmrcFiledReturn, hmrcBoxesToAlfa } from "@/lib/hmrc/vat-filed-returns";
import type { VatBoxes } from "@/lib/vat-return/calc";
import {
  applyCorrections,
  errorThresholdPence,
  filedPeriodError,
  withinCorrectionWindow,
  type FiledPeriodError,
  type IncludedCorrection,
} from "@/lib/vat-return/corrections";
import { listVatReturnSubmissions } from "@/lib/vat-return/history";
import { listVatReturnPeriods, type VatReturnPeriod } from "@/lib/vat-return/periods";
import { getVatReturn } from "@/lib/vat-return/queries";

/**
 * A VAT return as it would be filed (roadmap item 18, PR 6): the books'
 * figures plus any corrections of earlier errors carried into it. The review
 * screen, preparing and submitting all use this, so they agree on the boxes.
 */
export async function getVatReturnForFiling(companyId: string, period: VatReturnPeriod) {
  const result = await getVatReturn(companyId, period);
  if (!result.ok) return result;
  const corrections = period.periodKey ? await listIncludedCorrections(companyId, period.periodKey) : [];
  return { ...applyCorrections(result, corrections), ok: true as const };
}

/** Corrections carried into one return. */
export async function listIncludedCorrections(companyId: string, periodKey: string): Promise<IncludedCorrection[]> {
  return getDb()
    .select({
      sourcePeriodKey: vatReturnCorrections.sourcePeriodKey,
      sourcePeriodStart: vatReturnCorrections.sourcePeriodStart,
      sourcePeriodEnd: vatReturnCorrections.sourcePeriodEnd,
      netErrorPence: vatReturnCorrections.netErrorPence,
    })
    .from(vatReturnCorrections)
    .where(
      and(
        eq(vatReturnCorrections.companyId, companyId),
        eq(vatReturnCorrections.environment, hmrcEnvironment()),
        eq(vatReturnCorrections.periodKey, periodKey),
      ),
    )
    .orderBy(vatReturnCorrections.sourcePeriodEnd);
}

export interface FiledFigures {
  /** HMRC's copy: null when HMRC has none, undefined until Alfa has asked. */
  hmrc: VatBoxes | null | undefined;
  /** What Alfa sent, when the return was submitted from Alfa. */
  sent: VatBoxes | null;
  /** The figures errors are measured from: HMRC's, or else what Alfa sent. */
  filed: VatBoxes | null;
}

/** What a filed return said, from HMRC and from Alfa's own submission. */
export async function getFiledFigures(companyId: string, periodKey: string): Promise<FiledFigures> {
  const [held, submissions] = await Promise.all([
    getHmrcFiledReturn(companyId, periodKey),
    listVatReturnSubmissions(companyId, periodKey),
  ]);
  const accepted = submissions.find((s) => s.outcome === "accepted");
  const sent = accepted ? hmrcBoxesToAlfa(accepted.sent as Record<string, unknown>) : null;
  const hmrc = held === undefined ? undefined : held.boxes;
  return { hmrc, sent, filed: hmrc ?? sent };
}

/** How much of one filed return's error has been carried into later returns. */
async function correctedPence(companyId: string, periodKey: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: sum(vatReturnCorrections.netErrorPence).mapWith(Number) })
    .from(vatReturnCorrections)
    .where(
      and(
        eq(vatReturnCorrections.companyId, companyId),
        eq(vatReturnCorrections.environment, hmrcEnvironment()),
        eq(vatReturnCorrections.sourcePeriodKey, periodKey),
      ),
    );
  return row?.total ?? 0;
}

/**
 * The filed returns whose net VAT the books now put differently, with what is
 * left to correct after corrections already made. Only HMRC's periods, only
 * ones Alfa knows the filed figures for, and only within HMRC's four years of
 * `forPeriod` (the return a correction would go on) when it is given.
 */
export async function listFiledPeriodErrors(
  companyId: string,
  forPeriod?: Pick<VatReturnPeriod, "periodStart" | "dueDate">,
): Promise<{ errors: FiledPeriodError[]; unchecked: VatReturnPeriod[] }> {
  const { periods, source } = await listVatReturnPeriods(companyId);
  if (source !== "hmrc") return { errors: [], unchecked: [] };
  const filed = periods.filter(
    (p) =>
      p.status === "filed" &&
      p.periodKey &&
      (!forPeriod || (p.periodEnd < forPeriod.periodStart && withinCorrectionWindow(p.periodEnd, forPeriod.dueDate))),
  );
  const errors: FiledPeriodError[] = [];
  const unchecked: VatReturnPeriod[] = [];
  for (const p of filed) {
    const figures = await getFiledFigures(companyId, p.periodKey!);
    if (!figures.filed) {
      unchecked.push(p);
      continue;
    }
    // With any corrections it carried, so it compares like for like with what was filed.
    const current = await getVatReturnForFiling(companyId, p);
    if (!current.ok) continue;
    const error = filedPeriodError({
      periodKey: p.periodKey!,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      filed: figures.filed,
      current: current.boxes,
      correctedPence: await correctedPence(companyId, p.periodKey!),
    });
    if (error.errorPence !== 0) errors.push(error);
  }
  return { errors, unchecked };
}

/** Once HMRC accepts a return, its corrections are filed and can't be taken out. */
export async function markCorrectionsFiled(companyId: string, periodKey: string, now: Date) {
  await getDb()
    .update(vatReturnCorrections)
    .set({ filedAt: now })
    .where(
      and(
        eq(vatReturnCorrections.companyId, companyId),
        eq(vatReturnCorrections.environment, hmrcEnvironment()),
        eq(vatReturnCorrections.periodKey, periodKey),
        isNull(vatReturnCorrections.filedAt),
      ),
    );
}

export type CorrectionChange = { ok: true; count: number } | { ok: false; error: string };

/**
 * Carry the errors left on earlier filed returns into this one, as long as
 * their net value, with any corrections it already carries, is within HMRC's
 * limit for this return. Each correction's amount is fixed now.
 */
export async function addCorrections(companyId: string, userId: string, period: VatReturnPeriod): Promise<CorrectionChange> {
  if (period.source !== "hmrc" || !period.periodKey) {
    return { ok: false, error: "Connect to HMRC and check your VAT periods first." };
  }
  if (period.status === "filed") return { ok: false, error: "This return has already been filed." };
  if (period.status === "in_progress") {
    return { ok: false, error: "Corrections go on a return once its period has ended." };
  }
  const base = await getVatReturn(companyId, period);
  if (!base.ok) return { ok: false, error: "Alfa can't work out this return for your VAT scheme yet." };
  const { errors } = await listFiledPeriodErrors(companyId, period);
  if (errors.length === 0) return { ok: false, error: "There are no errors on earlier returns to correct." };
  const included = await listIncludedCorrections(companyId, period.periodKey);
  const onThisReturn = new Map(included.map((c) => [c.sourcePeriodKey, c.netErrorPence]));
  const already = included.reduce((t, c) => t + c.netErrorPence, 0);
  const total = already + errors.reduce((t, e) => t + e.errorPence, 0);
  if (Math.abs(total) > errorThresholdPence(base.boxes.totalValueSalesExVAT)) {
    return {
      ok: false,
      error: "These errors are over HMRC's limit for correcting on this return. Report them to HMRC on form VAT652 instead.",
    };
  }
  const environment = hmrcEnvironment();
  const periodKey = period.periodKey;
  // Each row is written as the total it should hold (what it carried plus the
  // error left), not added to, so two requests at once (a double click, two
  // tabs) write the same figure rather than counting the error twice.
  await getDb().transaction(async (tx) => {
    for (const e of errors) {
      const netErrorPence = (onThisReturn.get(e.periodKey) ?? 0) + e.errorPence;
      await tx
        .insert(vatReturnCorrections)
        .values({
          companyId,
          environment,
          sourcePeriodKey: e.periodKey,
          sourcePeriodStart: e.periodStart,
          sourcePeriodEnd: e.periodEnd,
          periodKey,
          netErrorPence,
          createdByUserId: userId,
        })
        .onConflictDoUpdate({
          target: [
            vatReturnCorrections.companyId,
            vatReturnCorrections.environment,
            vatReturnCorrections.sourcePeriodKey,
            vatReturnCorrections.periodKey,
          ],
          set: {
            netErrorPence,
            createdByUserId: userId,
            createdAt: new Date(),
          },
          // A correction HMRC already has stays as it was.
          setWhere: isNull(vatReturnCorrections.filedAt),
        });
    }
  });
  return { ok: true, count: errors.length };
}

/** Take the corrections back out of a return that hasn't been filed. */
export async function removeCorrections(companyId: string, period: VatReturnPeriod): Promise<CorrectionChange> {
  if (!period.periodKey) return { ok: false, error: "This return carries no corrections." };
  if (period.status === "filed") {
    return { ok: false, error: "This return has been filed, so its corrections are with HMRC." };
  }
  const removed = await getDb()
    .delete(vatReturnCorrections)
    .where(
      and(
        eq(vatReturnCorrections.companyId, companyId),
        eq(vatReturnCorrections.environment, hmrcEnvironment()),
        eq(vatReturnCorrections.periodKey, period.periodKey),
        isNull(vatReturnCorrections.filedAt),
      ),
    )
    .returning({ id: vatReturnCorrections.id });
  if (removed.length === 0) return { ok: false, error: "This return carries no corrections." };
  return { ok: true, count: removed.length };
}
