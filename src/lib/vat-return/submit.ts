import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, users, vatObligations } from "@/db/schema";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { sendEmail } from "@/lib/email";
import { isDemoCompany } from "@/lib/demo/guard";
import { reportError } from "@/lib/errors/report";
import { escapeHtml } from "@/lib/html";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { syncVatObligations, vrnFromVatNumber } from "@/lib/hmrc/vat-obligations";
import { fetchSubmittedVatReturn, submitErrorMessage, submitVatReturnToHmrc } from "@/lib/hmrc/vat-returns";
import { formatGBP } from "@/lib/money";
import { beginTaxSubmission, recordTaxSubmission, releaseTaxSubmission } from "@/lib/tax/submissions";
import { getHmrcAccessToken, HmrcNotConnectedError } from "@/lib/hmrc/connections";
import { HmrcNotConfiguredError } from "@/lib/hmrc/config";
import { HmrcOAuthError } from "@/lib/hmrc/oauth";
import { hmrcVatReturnBody, type VatBoxes } from "@/lib/vat-return/calc";
import { findVatReturnPeriod } from "@/lib/vat-return/periods";
import { getVatReturnForFiling, markCorrectionsFiled } from "@/lib/vat-return/filing";
import { changedBoxes, vatReturnBlockers } from "@/lib/vat-return/review";

/**
 * Submit a VAT return to HMRC (roadmap item 18, PR 4). The boxes are worked
 * out again here and must match what the person saw when they made the
 * declaration. Every attempt is recorded; an accepted one locks the books to
 * the period end in the same transaction (recordTaxSubmission).
 *
 * The period is claimed with a pending submission row before anything is
 * sent (beginTaxSubmission), so a double click or a second admin is refused
 * while one is on its way. If an attempt got no answer, or the process died
 * after sending, the next attempt asks HMRC whether it already has the return
 * before sending anything.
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

  const result = await getVatReturnForFiling(companyId, period);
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

  // A demo company's return goes through every check above and is recorded
  // and locked like a real one, but nothing is sent: HMRC never sees it.
  if (await isDemoCompany(companyId)) {
    const claim = await beginTaxSubmission({ ...record, now });
    if (!claim.ok) {
      return {
        ok: false,
        error:
          claim.reason === "in_flight"
            ? "This return is already on its way. Wait a minute, then refresh the page."
            : "This return has already been submitted from Alfa.",
      };
    }
    const receipt = demoVatReceipt(claim.submissionId, result.netVatPence, now);
    await recordTaxSubmission({
      ...record,
      submissionId: claim.submissionId,
      response: receipt,
      httpStatus: 201,
      receiptId: receipt.formBundleNumber,
    });
    await markObligationFiled(companyId, environment, periodKey, receipt.processingDate.slice(0, 10), userId);
    await fileCorrections(companyId, periodKey, now, userId);
    return {
      ok: true,
      submissionId: claim.submissionId,
      receiptId: receipt.formBundleNumber,
      processingDate: receipt.processingDate,
    };
  }

  // Make sure Alfa can call HMRC at all before claiming the period, so a
  // missing connection is reported as such, not as an unanswered attempt.
  try {
    await getHmrcAccessToken(companyId, { now, fetchImpl: params.fetchImpl });
  } catch (e) {
    const reason = notSentReason(e);
    if (reason) return { ok: false, error: reason };
    throw e;
  }

  // Claim the period before sending, so a double click, a second admin or a
  // crash after sending can't lead to a second send.
  const claim = await beginTaxSubmission({ ...record, now });
  if (!claim.ok) {
    return {
      ok: false,
      error:
        claim.reason === "in_flight"
          ? "This return is already on its way to HMRC. Wait a minute, then refresh the page."
          : "This return has already been submitted from Alfa.",
    };
  }
  const submissionId = claim.submissionId;

  let outcome: Awaited<ReturnType<typeof submitVatReturnToHmrc>>;
  try {
    // An earlier attempt went unanswered: HMRC may have it already.
    if (claim.earlierUnanswered) {
      const held = await fetchSubmittedVatReturn(companyId, { ...call, periodKey }, opts);
      if (held) {
        await recordTaxSubmission({
          ...record,
          submissionId,
          response: { confirmedByRetrieval: true, ...held },
          httpStatus: 200,
          receiptId: null,
          confirmedFiled: true,
        });
        await markObligationFiled(companyId, environment, periodKey, todayIsoDate(now), userId);
        await fileCorrections(companyId, periodKey, now, userId);
        return {
          ok: false,
          submissionId,
          error: "HMRC already has this return from the earlier attempt, so it wasn't sent again. The books are locked to the period end.",
        };
      }
    }
    outcome = await submitVatReturnToHmrc(companyId, { ...call, body }, opts);
  } catch (e) {
    // Failed before any request was made: nothing reached HMRC, so let the claim go.
    const reason = notSentReason(e);
    if (reason) {
      await releaseTaxSubmission(companyId, submissionId);
      return { ok: false, error: reason };
    }
    // Something broke on the way (maybe after HMRC got it): keep the attempt
    // as unanswered, so the next one asks HMRC first.
    await recordTaxSubmission({
      ...record,
      submissionId,
      response: { code: "NO_ANSWER", message: e instanceof Error ? e.message : String(e) },
      httpStatus: null,
      receiptId: null,
    });
    await reportError({ source: "vat_return.submit", error: e, companyId, actorUserId: userId });
    return { ok: false, submissionId, error: submitErrorMessage({ status: null, code: null, message: "" }) };
  }

  if (!outcome.ok) {
    await recordTaxSubmission({
      ...record,
      submissionId,
      response:
        outcome.body && typeof outcome.body === "object"
          ? (outcome.body as Record<string, unknown>)
          : { code: outcome.code ?? "NO_ANSWER", message: outcome.message },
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
    return { ok: false, submissionId, error: submitErrorMessage(outcome) };
  }

  await recordTaxSubmission({
    ...record,
    submissionId,
    response: outcome.receipt,
    httpStatus: outcome.status,
    receiptId: outcome.receipt.formBundleNumber,
    correlationId: outcome.correlationId,
  });
  await markObligationFiled(companyId, environment, periodKey, outcome.receipt.processingDate.slice(0, 10), userId);
  await fileCorrections(companyId, periodKey, now, userId);
  await emailReceipt({ companyId, userId, companyName: company?.name ?? "", period, boxes: result.boxes, netVatPence: result.netVatPence, receipt: outcome.receipt }).catch(
    (e: unknown) => reportError({ source: "vat_return.receipt_email", error: e, companyId, actorUserId: userId }),
  );
  return {
    ok: true,
    submissionId,
    receiptId: outcome.receipt.formBundleNumber,
    processingDate: outcome.receipt.processingDate,
  };
}

/**
 * The receipt a demo company is shown in place of HMRC's: shaped like HMRC's
 * answer so the screens show it the same way, with a reference that starts
 * DEMO- so nobody can take it for a real one.
 */
export function demoVatReceipt(submissionId: string, netVatPence: number, now: Date) {
  const digits = submissionId.replace(/[^0-9]/g, "").padEnd(12, "0").slice(0, 12);
  return {
    processingDate: now.toISOString(),
    formBundleNumber: `DEMO-${digits}`,
    paymentIndicator: netVatPence < 0 ? "BANK" : "DD",
    demo: true,
  };
}

/**
 * Why nothing could be sent, for errors raised before any request is made
 * (getHmrcAccessToken runs first in every HMRC call); null for anything else.
 */
function notSentReason(e: unknown): string | null {
  if (e instanceof HmrcNotConnectedError || e instanceof HmrcNotConfiguredError) return e.message;
  if (e instanceof HmrcOAuthError) {
    return "HMRC didn't renew Alfa's access, so nothing was sent. Try again, or connect to HMRC again in Settings.";
  }
  return null;
}

/**
 * The corrections HMRC now has on this return can't be taken out again. Runs
 * after HMRC has it, so a failure is reported, not shown; the remove action
 * also refuses once the return is filed.
 */
async function fileCorrections(companyId: string, periodKey: string, now: Date, userId: string) {
  try {
    await markCorrectionsFiled(companyId, periodKey, now);
  } catch (e) {
    await reportError({ source: "vat_return.corrections_filed", error: e, companyId, actorUserId: userId });
  }
}

/**
 * Show the period as filed straight away; the next sync confirms it from
 * HMRC. It runs after HMRC has the return and the receipt and lock are
 * stored, so a failure here is reported rather than shown as a failed
 * submission.
 */
async function markObligationFiled(
  companyId: string,
  environment: "sandbox" | "production",
  periodKey: string,
  receivedOn: string,
  userId: string,
) {
  try {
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
  } catch (e) {
    await reportError({ source: "vat_return.mark_filed", error: e, companyId, actorUserId: userId });
  }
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
