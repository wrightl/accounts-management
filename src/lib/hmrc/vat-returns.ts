import "server-only";
import { z } from "zod";
import { HmrcApiError, hmrcCall } from "@/lib/hmrc/client";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";

/**
 * HMRC's VAT (MTD) returns endpoints (roadmap item 18, PR 4): submit a
 * return, and read back one HMRC already holds. The nine-box body comes from
 * hmrcVatReturnBody in src/lib/vat-return/calc.ts.
 */

const receiptSchema = z.object({
  processingDate: z.string().min(1),
  /** HMRC's receipt reference for the return. */
  formBundleNumber: z.string().min(1),
  /** "DD" when HMRC will collect by Direct Debit, "BANK" when a repayment goes to the bank. */
  paymentIndicator: z.string().optional(),
  chargeRefNumber: z.string().optional(),
});
export type HmrcVatReceipt = z.infer<typeof receiptSchema>;

interface CallParams {
  vrn: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  testScenario?: string;
}

export type HmrcSubmitOutcome =
  | { ok: true; status: number; receipt: HmrcVatReceipt; correlationId: string | null; body: unknown }
  | {
      ok: false;
      /** Null when HMRC couldn't be reached, so it may or may not have the return. */
      status: number | null;
      code: string | null;
      message: string;
      correlationId: string | null;
      body: unknown;
    };

/** Send a VAT return to HMRC. Never throws for HMRC's own answers, so the attempt can be recorded either way. */
export async function submitVatReturnToHmrc(
  companyId: string,
  params: CallParams & { body: Record<string, unknown> },
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<HmrcSubmitOutcome> {
  try {
    const res = await hmrcCall(
      companyId,
      {
        method: "POST",
        path: `/organisations/vat/${params.vrn}/returns`,
        body: params.body,
        fraud: params.fraud,
        actorUserId: params.actorUserId,
        testScenario: params.testScenario,
      },
      options,
    );
    const receipt = receiptSchema.safeParse(res.body);
    if (!receipt.success) {
      // HMRC said yes but sent something unreadable: treat as unknown, so the
      // next attempt checks with HMRC before sending again.
      return {
        ok: false,
        status: null,
        code: "UNREADABLE_RECEIPT",
        message: "HMRC answered, but Alfa couldn't read the receipt.",
        correlationId: res.correlationId,
        body: res.body,
      };
    }
    return { ok: true, status: res.status, receipt: receipt.data, correlationId: res.correlationId, body: res.body };
  } catch (e) {
    if (e instanceof HmrcApiError) {
      return { ok: false, status: e.status, code: e.code, message: e.message, correlationId: e.correlationId, body: e.body };
    }
    throw e;
  }
}

const returnSchema = z.object({
  periodKey: z.string(),
  vatDueSales: z.number(),
  vatDueAcquisitions: z.number(),
  totalVatDue: z.number(),
  vatReclaimedCurrPeriod: z.number(),
  netVatDue: z.number(),
  totalValueSalesExVAT: z.number(),
  totalValuePurchasesExVAT: z.number(),
  totalValueGoodsSuppliedExVAT: z.number(),
  totalAcquisitionsExVAT: z.number(),
});
export type HmrcVatReturn = z.infer<typeof returnSchema>;

/** The return HMRC holds for a period, or null when it has none. */
export async function fetchSubmittedVatReturn(
  companyId: string,
  params: CallParams & { periodKey: string },
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<HmrcVatReturn | null> {
  try {
    const res = await hmrcCall(
      companyId,
      {
        path: `/organisations/vat/${params.vrn}/returns/${encodeURIComponent(params.periodKey)}`,
        fraud: params.fraud,
        actorUserId: params.actorUserId,
        testScenario: params.testScenario,
      },
      options,
    );
    const parsed = returnSchema.safeParse(res.body);
    if (!parsed.success) throw new HmrcApiError("HMRC sent a VAT return Alfa couldn't read.", res.status, "UNREADABLE_RESPONSE");
    return parsed.data;
  } catch (e) {
    if (e instanceof HmrcApiError && e.status === 404) return null;
    throw e;
  }
}

/** What to tell the person for HMRC's VAT return errors. */
export function submitErrorMessage(outcome: { status: number | null; code: string | null; message: string }): string {
  switch (outcome.code) {
    case "DUPLICATE_SUBMISSION":
      return "HMRC already has a return for this period, so it wasn't sent again.";
    case "TAX_PERIOD_NOT_ENDED":
      return "HMRC won't take this return until the period has ended.";
    case "NOT_FINALISED":
      return "HMRC needs the declaration to be confirmed.";
    case "INVALID_VRN":
    case "VRN_INVALID":
      return "HMRC doesn't recognise the company's VAT number. Check it in Settings.";
    case "INVALID_PERIODKEY":
    case "PERIOD_KEY_INVALID":
      return "HMRC doesn't recognise this VAT period. Check with HMRC now in Settings, then try again.";
    case "CLIENT_OR_AGENT_NOT_AUTHORISED":
      return "HMRC says Alfa isn't allowed to file for this VAT number. Connect to HMRC again with the business's own Government Gateway account.";
  }
  if (outcome.status === null) {
    return "Alfa couldn't confirm whether HMRC received the return. Alfa will check with HMRC before it sends it again.";
  }
  if (outcome.status >= 500) {
    return "HMRC's service had a problem, so it may or may not have the return. Try again in a few minutes: Alfa will check with HMRC before it sends it again.";
  }
  return `HMRC refused the return: ${outcome.message}`;
}
