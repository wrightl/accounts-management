/**
 * Errors on filed VAT returns and correcting them on a later one (roadmap
 * item 18, PR 6), following HMRC's VAT Notice 700/45. Pure, so the rules can
 * be tested without a database.
 *
 * An error is the change in a filed return's net VAT (Box 3 less Box 4):
 * what the books say now against what HMRC holds. Errors on returns from the
 * last four years can go on the next return as long as their net value is
 * no more than £10,000, or 1% of that return's Box 6 up to £50,000, and they
 * weren't deliberate. The net value goes in Box 1 when more VAT is owed and in
 * Box 4 when HMRC owes the company. Bigger errors are reported to HMRC
 * separately, on form VAT652. Boxes 6 to 9 aren't corrected this way.
 */
import type { VatBoxes, VatReturn } from "@/lib/vat-return/calc";

/** £10,000: errors up to this can always go on the next return. */
export const ERROR_THRESHOLD_FLOOR_PENCE = 1_000_000;
/** £50,000: the most that can go on the next return, whatever its Box 6. */
export const ERROR_THRESHOLD_CAP_PENCE = 5_000_000;
/** HMRC only lets errors from the last four years be corrected. */
export const CORRECTION_YEARS = 4;

export const VAT652_URL = "https://www.gov.uk/government/publications/vat-notification-of-errors-in-vat-returns-vat652";

/** Net VAT on a return, in pence: positive to pay, negative to get back. */
export function netVatOf(boxes: Pick<VatBoxes, "totalVatDue" | "vatReclaimedCurrPeriod">): number {
  return boxes.totalVatDue - boxes.vatReclaimedCurrPeriod;
}

/**
 * The most that can be corrected on a return with this Box 6 (whole pounds):
 * £10,000, or 1% of Box 6 if that is more, up to £50,000.
 */
export function errorThresholdPence(box6Pounds: number): number {
  const onePercent = Math.floor(Math.max(0, box6Pounds) * 100 * 0.01);
  return Math.min(ERROR_THRESHOLD_CAP_PENCE, Math.max(ERROR_THRESHOLD_FLOOR_PENCE, onePercent));
}

export interface FiledPeriodError {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  /** Net VAT as filed. */
  filedNetPence: number;
  /** Net VAT the books give now. */
  currentNetPence: number;
  /** Already carried into a later return. */
  correctedPence: number;
  /** What is left to correct: positive when more is owed to HMRC. */
  errorPence: number;
}

/** The error left on one filed return, once corrections already made are taken off. */
export function filedPeriodError(p: {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  filed: Pick<VatBoxes, "totalVatDue" | "vatReclaimedCurrPeriod">;
  current: Pick<VatBoxes, "totalVatDue" | "vatReclaimedCurrPeriod">;
  correctedPence: number;
}): FiledPeriodError {
  const filedNetPence = netVatOf(p.filed);
  const currentNetPence = netVatOf(p.current);
  return {
    periodKey: p.periodKey,
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    filedNetPence,
    currentNetPence,
    correctedPence: p.correctedPence,
    errorPence: currentNetPence - filedNetPence - p.correctedPence,
  };
}

/** Whether an earlier period is recent enough to correct on a return due on `dueDate`. */
export function withinCorrectionWindow(periodEnd: string, dueDate: string): boolean {
  const cutoff = `${Number(dueDate.slice(0, 4)) - CORRECTION_YEARS}${dueDate.slice(4)}`;
  return periodEnd >= cutoff;
}

export interface IncludedCorrection {
  sourcePeriodKey: string;
  sourcePeriodStart: string;
  sourcePeriodEnd: string;
  netErrorPence: number;
}

export type ReturnWithCorrections<R extends Pick<VatReturn, "boxes" | "netVatPence">> = R & {
  corrections: IncludedCorrection[];
  /** The net of the corrections: in Box 1 if positive, in Box 4 if negative. */
  correctionPence: number;
  /** The return's own figures before corrections. */
  uncorrectedBoxes: VatBoxes;
};

/** Add the corrections carried into a return to its boxes: the net goes in Box 1 or Box 4. */
export function applyCorrections<R extends Pick<VatReturn, "boxes" | "netVatPence">>(
  result: R,
  corrections: IncludedCorrection[],
): ReturnWithCorrections<R> {
  const correctionPence = corrections.reduce((t, c) => t + c.netErrorPence, 0);
  const box1 = result.boxes.vatDueSales + Math.max(0, correctionPence);
  const box4 = result.boxes.vatReclaimedCurrPeriod + Math.max(0, -correctionPence);
  const box3 = box1 + result.boxes.vatDueAcquisitions;
  const netVatPence = box3 - box4;
  return {
    ...result,
    uncorrectedBoxes: result.boxes,
    boxes: {
      ...result.boxes,
      vatDueSales: box1,
      totalVatDue: box3,
      vatReclaimedCurrPeriod: box4,
      netVatDue: Math.abs(netVatPence),
    },
    netVatPence,
    corrections,
    correctionPence,
  };
}

/**
 * Why a return can't carry its corrections, or null when it can: their net
 * value is over the threshold for this return's Box 6.
 */
export function correctionBlocker(correctionPence: number, box6Pounds: number): string | null {
  if (Math.abs(correctionPence) <= errorThresholdPence(box6Pounds)) return null;
  return "The corrections from earlier returns are now over HMRC's limit for this return. Take them out and report them to HMRC on form VAT652.";
}
