import "server-only";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, taxSubmissions, users, vatObligations } from "@/db/schema";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { sendEmail } from "@/lib/email";
import { reportError } from "@/lib/errors/report";
import { escapeHtml } from "@/lib/html";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { syncVatObligations, vrnFromVatNumber } from "@/lib/hmrc/vat-obligations";
import { fetchSubmittedVatReturn, submitErrorMessage, submitVatReturnToHmrc } from "@/lib/hmrc/vat-returns";
import { formatGBP } from "@/lib/money";
import { recordTaxSubmission } from "@/lib/tax/submissions";
import { hmrcVatReturnBody, type VatBoxes } from "@/lib/vat-return/calc";
import { findVatReturnPeriod } from "@/lib/vat-return/periods";
import { getVatReturn } from "@/lib/vat-return/queries";
import { changedBoxes, vatReturnBlockers } from "@/lib/vat-return/review";

/**
 * Submit a VAT return to HMRC (roadmap item 18, PR 4). The boxes are worked
 * out again here and must match what the person saw when they made the
 * declaration. Every attempt is recorded; an accepted one locks the books to
 * the period end in the same transaction (recordTaxSubmission).
 *
 * If an earlier attempt got no answer from HMRC, HMRC is asked whether it
 * already has the return before anything is sent again, so a return is never
 * filed twice.
 */

export type SubmitVatReturnResult =
  | { ok: true; submissionId: string; receiptId: string; processingDate: string }
  | { ok: false; error: string; submissionId?: string };

export const VAT_DECLARATION =
  "When you submit this VAT information you are making a legal declaration that the information is true and complete. A false declaration can result in prosecution.";

export async function submitVatReturn(params: {
  companyId: string;
  userId: string;
  slug: string;
  /** The person ticked the declaration. */
  declared: boolean;
  /** The boxes as the person saw them when they declared. */
  expectedBoxes: VatBoxes;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<SubmitVatReturnResult> {
  const { companyId, userId } = params;
  const now = params.now ?? new Date();
  if (!params.declared) return { ok: false, error: "Confirm the declaration before submitting." };

  const period = await findVatReturnPeriod(companyId, params.slug, todayIsoDate(now));
  if (!period) return { ok: false, error: "That VAT period wasn't found." };
  if (period.source !== "hmrc" || !period.periodKey) {
    return { ok: false, error: "Connect to HMRC and check your VAT periods before submitting." };
  }
  if (period.status === "filed") return { ok: false, error: "HMRC already has this return." };
  if (period.status === "in_progress") return { ok: false, error: "HMRC won't take this return until the period has ended." };
  const periodKey = period.periodKey;

  const db = getDb();
  const [company] = await db
    .select({ vatNumber: companies.vatNumber, name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const vrn = vrnFromVatNumber(company?.vatNumber ?? null);
  if (!vrn) return { ok: false, error: "Add the company's VAT number in Settings first." };
  const environment = hmrcEnvironment();

  const attempts = await db
    .select({ id: taxSubmissions.id, receiptId: taxSubmissions.receiptId, httpStatus: taxSubmissions.httpStatus })
    .from(taxSubmissions)
    .where(
      and(
        eq(taxSubmissions.companyId, companyId),
        eq(taxSubmissions.environment, environment),
        eq(taxSubmissions.kind, "vat_return"),
        eq(taxSubmissions.periodKey, periodKey),
      ),
    )
    .orderBy(desc(taxSubmissions.submittedAt));
  if (attempts.some((a) => a.receiptId)) return { ok: false, error: "This return has already been submitted from Alfa." };

  const result = await getVatReturn(companyId, period);
  if (!result.ok) return { ok: false, error: "Alfa can't work out this return for your VAT scheme yet." };
  const blockers = vatReturnBlockers(result);
  if (blockers.length) return { ok: false, error: blockers[0]! };
  const changed = changedBoxes({ ...params.expectedBoxes }, result.boxes);
  if (changed.length) {
    return {
      ok: false,
      error: `The figures changed while you were checking them (${changed.length === 1 ? "Box" : "Boxes"} ${changed.join(", ")}). Check the return again before submitting.`,
    };
  }

  const body = hmrcVatReturnBody(periodKey, result.boxes, true);
  const call = { vrn, fraud: params.fraud, actorUserId: userId, testScenario: params.testScenario };
  const opts = { fetchImpl: params.fetchImpl, now };
  const record = {
    companyId,
    kind: "vat_return" as const,
    environment,
    periodKey,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    request: body,
    submittedByUserId: userId,
    lockThrough: period.periodEnd,
  };

  // An earlier attempt went unanswered: HMRC may have it already.
  if (attempts[0] && attempts[0].httpStatus === null) {
    const held = await fetchSubmittedVatReturn(companyId, { ...call, periodKey }, opts);
    if (held) {
      const row = await recordTaxSubmission({
        ...record,
        response: { confirmedByRetrieval: true, ...held },
        httpStatus: 200,
        receiptId: null,
        confirmedFiled: true,
      });
      await markObligationFiled(companyId, environment, periodKey, todayIsoDate(now));
      return {
        ok: false,
        submissionId: row.id,
        error: "HMRC already has this return from the earlier attempt, so it wasn't sent again. The books are locked to the period end.",
      };
    }
  }

  const outcome = await submitVatReturnToHmrc(companyId, { ...call, body }, opts);
  if (!outcome.ok) {
    const row = await recordTaxSubmission({
      ...record,
      response: outcome.body && typeof outcome.body === "object" ? (outcome.body as Record<string, unknown>) : { code: outcome.code, message: outcome.message },
      httpStatus: outcome.status,
      receiptId: null,
      correlationId: outcome.correlationId,
    });
    if (outcome.code === "DUPLICATE_SUBMISSION") {
      // HMRC's record wins: refresh the periods so Alfa shows the return as filed.
      await syncVatObligations({ companyId, fraud: params.fraud, actorUserId: userId, now, fetchImpl: params.fetchImpl }).catch(
        () => undefined,
      );
    }
    return { ok: false, submissionId: row.id, error: submitErrorMessage(outcome) };
  }

  const row = await recordTaxSubmission({
    ...record,
    response: outcome.receipt,
    httpStatus: outcome.status,
    receiptId: outcome.receipt.formBundleNumber,
    correlationId: outcome.correlationId,
  });
  await markObligationFiled(companyId, environment, periodKey, outcome.receipt.processingDate.slice(0, 10));
  await emailReceipt({ companyId, userId, companyName: company?.name ?? "", period, boxes: result.boxes, netVatPence: result.netVatPence, receipt: outcome.receipt }).catch(
    (e: unknown) => reportError({ source: "vat_return.receipt_email", error: e, companyId, actorUserId: userId }),
  );
  return {
    ok: true,
    submissionId: row.id,
    receiptId: outcome.receipt.formBundleNumber,
    processingDate: outcome.receipt.processingDate,
  };
}

/** Show the period as filed straight away; the next sync confirms it from HMRC. */
async function markObligationFiled(companyId: string, environment: "sandbox" | "production", periodKey: string, receivedOn: string) {
  await getDb()
    .update(vatObligations)
    .set({ status: "fulfilled", receivedOn })
    .where(
      and(
        eq(vatObligations.companyId, companyId),
        eq(vatObligations.environment, environment),
        eq(vatObligations.periodKey, periodKey),
      ),
    );
}

async function emailReceipt(p: {
  companyId: string;
  userId: string;
  companyName: string;
  period: { periodStart: string; periodEnd: string; slug: string };
  boxes: VatBoxes;
  netVatPence: number;
  receipt: { processingDate: string; formBundleNumber: string; chargeRefNumber?: string };
}) {
  const [user] = await getDb()
    .select({ email: users.email, name: users.name })
    .from(users)
    .where(and(eq(users.id, p.userId), eq(users.companyId, p.companyId), isNotNull(users.email)))
    .limit(1);
  if (!user?.email) return;
  const periodText = `${formatIsoDateLong(p.period.periodStart)} to ${formatIsoDateLong(p.period.periodEnd)}`;
  const net = p.netVatPence < 0 ? `${formatGBP(-p.netVatPence)} to come back from HMRC` : `${formatGBP(p.netVatPence)} to pay HMRC`;
  const lines = [
    `HMRC received the VAT return for ${p.companyName}, ${periodText}.`,
    `Receipt reference: ${p.receipt.formBundleNumber}`,
    `Received: ${p.receipt.processingDate}`,
    ...(p.receipt.chargeRefNumber ? [`Charge reference: ${p.receipt.chargeRefNumber}`] : []),
    `Net VAT: ${net}`,
    "The books are now locked up to the end of the period.",
  ];
  await sendEmail({
    to: user.email,
    subject: `VAT return received by HMRC: ${periodText}`,
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  });
}
