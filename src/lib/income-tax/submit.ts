import "server-only";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, itsaObligations, taxSubmissions, users } from "@/db/schema";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { sendEmail } from "@/lib/email";
import { demoReference, isDemoCompany } from "@/lib/demo/guard";
import { reportError } from "@/lib/errors/report";
import { escapeHtml } from "@/lib/html";
import { HmrcNotConfiguredError, hmrcEnvironment } from "@/lib/hmrc/config";
import { getHmrcAccessToken, HmrcNotConnectedError } from "@/lib/hmrc/connections";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { getStoredItsa } from "@/lib/hmrc/itsa";
import { fetchCumulativeSummary, submitCumulativeSummary, updateErrorMessage } from "@/lib/hmrc/itsa-updates";
import { HmrcOAuthError } from "@/lib/hmrc/oauth";
import { triggerItsaCalculation } from "@/lib/income-tax/calculations";
import { getItsaPeriodSummary } from "@/lib/income-tax/period-summary";
import { getItsaPeriod, type ItsaPeriod } from "@/lib/income-tax/periods";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import { summaryBlockers, toHmrcCumulativeBody, type PeriodSummary } from "@/lib/income-tax/summary";
import { formatGBP } from "@/lib/money";
import { beginTaxSubmission, recordTaxSubmission, releaseTaxSubmission } from "@/lib/tax/submissions";

/**
 * Send a quarterly update to HMRC (roadmap item 19, PR 3). The figures are
 * worked out again here and must match what the person saw. As with VAT, the
 * period is claimed before anything is sent, and after an unanswered attempt
 * HMRC is asked first, so an update is never sent twice.
 *
 * Unlike a VAT return, the books aren't locked: each update covers the tax
 * year so far, so a change to an earlier quarter goes into the next update.
 * And a quarter is sent once: later changes go in the next update or, after
 * the last quarter, the final declaration.
 */

export type SubmitQuarterlyUpdateResult =
  | { ok: true; submissionId: string; receiptId: string }
  | { ok: false; error: string; submissionId?: string };

/** The key a quarterly update is recorded under in tax_submissions. */
export function quarterlyPeriodKey(businessId: string, periodEnd: string): string {
  return `${businessId}:${periodEnd}`;
}

/** Why this update can't be sent yet, for the review screen as well as the submit. */
export function quarterlyUpdateBlockers(summary: PeriodSummary): string[] {
  const out = summaryBlockers(summary);
  if (summary.checks.length) {
    out.push(
      `Confirm where ${summary.checks.length === 1 ? "this category goes" : "these categories go"} first: ${summary.checks.map((c) => c.category).join(", ")}.`,
    );
  }
  return out;
}

/** The same object, stringified with its keys in order, so two can be compared. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function submitQuarterlyUpdate(params: {
  companyId: string;
  userId: string;
  slug: string;
  /** The body as the person saw it on the review screen. */
  expectedBody: unknown;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<SubmitQuarterlyUpdateResult> {
  const { companyId, userId } = params;
  const now = params.now ?? new Date();
  const period = await getItsaPeriod(companyId, params.slug, todayIsoDate(now));
  if (!period) return { ok: false, error: "That quarter wasn't found." };
  if (period.source !== "hmrc") {
    return { ok: false, error: "Connect to HMRC and check your Income Tax periods before sending." };
  }
  if (period.status === "filed") return { ok: false, error: "HMRC already has this update." };
  if (period.status === "in_progress") return { ok: false, error: "Send this update once the quarter has ended." };

  const [settings, stored] = await Promise.all([getIncomeTaxSettings(companyId), getStoredItsa(companyId)]);
  const businessId = stored?.businesses.find((b) => b.linked)?.businessId;
  if (!businessId) return { ok: false, error: "Choose which of your businesses these books are for on the Income Tax page." };
  // A demo company sends nothing, so it doesn't need a number: where this
  // server can't seal one, the demo has none and can't be given one.
  const demo = await isDemoCompany(companyId);
  if (!settings.nino && !demo) {
    return { ok: false, error: "Add your National Insurance number on the Income Tax page first." };
  }

  const result = await getItsaPeriodSummary(companyId, period);
  if (!result.ok) return { ok: false, error: "Choose cash basis or traditional accounting in Settings first." };
  const blockers = quarterlyUpdateBlockers(result.summary);
  if (blockers.length) return { ok: false, error: blockers[0]! };
  const body = toHmrcCumulativeBody(result.summary, period);
  if (stableJson(body) !== stableJson(params.expectedBody)) {
    return { ok: false, error: "The figures changed while you were checking them. Check the update again before sending." };
  }

  const environment = hmrcEnvironment();
  const periodKey = quarterlyPeriodKey(businessId, period.periodEnd);
  const call = {
    // Only a demo gets this far without one, and a demo never makes the call.
    nino: settings.nino ?? "",
    businessId,
    taxYear: period.taxYear,
    fraud: params.fraud,
    actorUserId: userId,
    testScenario: params.testScenario,
  };
  const opts = { fetchImpl: params.fetchImpl, now };
  const record = {
    companyId,
    kind: "itsa_quarterly" as const,
    environment,
    periodKey,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    request: body,
    submittedByUserId: userId,
    // No books lock: later updates carry corrections to earlier quarters.
    lockThrough: null,
  };

  // A demo company's update goes through every check above and is recorded
  // like a real one, but nothing is sent: HMRC never sees it, no receipt is
  // emailed and no calculation is asked for.
  if (demo) {
    const claim = await beginTaxSubmission({ ...record, now });
    if (!claim.ok) {
      return {
        ok: false,
        error:
          claim.reason === "in_flight"
            ? "This update is already on its way. Wait a minute, then refresh the page."
            : "This update has already been sent from Alfa.",
      };
    }
    const receiptId = demoReference(claim.submissionId);
    await recordTaxSubmission({
      ...record,
      submissionId: claim.submissionId,
      response: { accepted: true, receivedAt: now.toISOString(), demo: true },
      httpStatus: 204,
      receiptId,
    });
    await markObligationFulfilled(companyId, businessId, period, todayIsoDate(now), userId);
    return { ok: true, submissionId: claim.submissionId, receiptId };
  }

  try {
    await getHmrcAccessToken(companyId, { now, fetchImpl: params.fetchImpl });
  } catch (e) {
    const reason = notSentReason(e);
    if (reason) return { ok: false, error: reason };
    throw e;
  }

  const claim = await beginTaxSubmission({ ...record, now });
  if (!claim.ok) {
    return {
      ok: false,
      error:
        claim.reason === "in_flight"
          ? "This update is already on its way to HMRC. Wait a minute, then refresh the page."
          : "This update has already been sent from Alfa.",
    };
  }
  const submissionId = claim.submissionId;

  let outcome: Awaited<ReturnType<typeof submitCumulativeSummary>>;
  try {
    if (claim.earlierUnanswered) {
      // HMRC holds one summary per tax year: if it runs to this quarter's end or later, it has this update.
      const held = await fetchCumulativeSummary(companyId, call, opts);
      if (held && held.periodEnd >= period.periodEnd) {
        await recordTaxSubmission({
          ...record,
          submissionId,
          response: { confirmedByRetrieval: true, periodEnd: held.periodEnd },
          httpStatus: 200,
          receiptId: null,
          confirmedFiled: true,
        });
        await markObligationFulfilled(companyId, businessId, period, todayIsoDate(now), userId);
        return {
          ok: false,
          submissionId,
          error: "HMRC already has this update from the earlier attempt, so it wasn't sent again.",
        };
      }
    }
    outcome = await submitCumulativeSummary(companyId, { ...call, body }, opts);
  } catch (e) {
    const reason = notSentReason(e);
    if (reason) {
      await releaseTaxSubmission(companyId, submissionId);
      return { ok: false, error: reason };
    }
    await recordTaxSubmission({
      ...record,
      submissionId,
      response: { code: "NO_ANSWER", message: e instanceof Error ? e.message : String(e) },
      httpStatus: null,
      receiptId: null,
    });
    await reportError({ source: "income_tax.submit", error: e, companyId, actorUserId: userId });
    return { ok: false, submissionId, error: updateErrorMessage({ status: null, code: null, message: "" }) };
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
    return { ok: false, submissionId, error: updateErrorMessage(outcome) };
  }

  // HMRC sends no body for an accepted update: its correlation ID is the reference to quote.
  const receiptId = outcome.correlationId ?? `accepted-${now.toISOString()}`;
  await recordTaxSubmission({
    ...record,
    submissionId,
    response: { accepted: true, receivedAt: now.toISOString() },
    httpStatus: outcome.status,
    receiptId,
    correlationId: outcome.correlationId,
  });
  await markObligationFulfilled(companyId, businessId, period, todayIsoDate(now), userId);
  const [company] = await getDb()
    .select({ name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  await emailReceipt({
    companyId,
    userId,
    companyName: company?.name ?? "",
    period,
    summary: result.summary,
    receiptId,
    receivedAt: now,
  }).catch((e: unknown) => reportError({ source: "income_tax.receipt_email", error: e, companyId, actorUserId: userId }));
  // HMRC's tax calculation on the new figures, shown on the Income Tax page once HMRC has worked it out.
  // The update is in either way, so a refusal is reported rather than shown.
  await triggerItsaCalculation({
    companyId,
    userId,
    taxYear: period.taxYear,
    type: "in-year",
    fraud: params.fraud,
    now,
    fetchImpl: params.fetchImpl,
    testScenario: params.testScenario,
  })
    .then((r) =>
      r.ok
        ? undefined
        : reportError({
            source: "income_tax.calculation_trigger",
            error: new Error(`HMRC refused the calculation after an update (${r.code ?? "no code"}): ${r.error}`),
            companyId,
            actorUserId: userId,
          }),
    )
    .catch((e: unknown) => reportError({ source: "income_tax.calculation_trigger", error: e, companyId, actorUserId: userId }));
  return { ok: true, submissionId, receiptId };
}

function notSentReason(e: unknown): string | null {
  if (e instanceof HmrcNotConnectedError || e instanceof HmrcNotConfiguredError) return e.message;
  if (e instanceof HmrcOAuthError) {
    return "HMRC didn't renew Alfa's access, so nothing was sent. Try again, or connect to HMRC again in Settings.";
  }
  return null;
}

/** Show the quarter as received straight away; the next sync confirms it from HMRC. */
async function markObligationFulfilled(
  companyId: string,
  businessId: string,
  period: ItsaPeriod,
  receivedOn: string,
  userId: string,
) {
  try {
    await getDb()
      .update(itsaObligations)
      .set({ status: "fulfilled", receivedOn })
      .where(
        and(
          eq(itsaObligations.companyId, companyId),
          eq(itsaObligations.environment, hmrcEnvironment()),
          eq(itsaObligations.kind, "quarterly"),
          eq(itsaObligations.businessId, businessId),
          eq(itsaObligations.periodEnd, period.periodEnd),
        ),
      );
  } catch (e) {
    await reportError({ source: "income_tax.mark_fulfilled", error: e, companyId, actorUserId: userId });
  }
}

async function emailReceipt(p: {
  companyId: string;
  userId: string;
  companyName: string;
  period: ItsaPeriod;
  summary: PeriodSummary;
  receiptId: string;
  receivedAt: Date;
}) {
  const [user] = await getDb()
    .select({ email: users.email })
    .from(users)
    // Not filtered on users.company_id, which is only the company the person has open now: p.userId comes from the session.
    .where(and(eq(users.id, p.userId), isNotNull(users.email)))
    .limit(1);
  if (!user?.email) return;
  const periodText = `${formatIsoDateLong(p.period.periodStart)} to ${formatIsoDateLong(p.period.periodEnd)}`;
  const lines = [
    `HMRC received the quarterly update for ${p.companyName}, ${periodText}.`,
    `Reference: ${p.receiptId}`,
    `Received: ${p.receivedAt.toISOString()}`,
    `Turnover so far: ${formatGBP(p.summary.turnoverPence)}`,
    `Expenses so far: ${formatGBP(p.summary.totalExpensesPence)}`,
    "Each update covers the tax year so far, so any later change goes into the next one.",
  ];
  await sendEmail({
    to: user.email,
    subject: `Quarterly update received by HMRC: ${periodText}`,
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  });
}

export interface QuarterlySubmissionRow {
  id: string;
  submittedAt: Date;
  httpStatus: number | null;
  receiptId: string | null;
  submittedByName: string | null;
  /** HMRC's error code, when it refused. */
  code: string | null;
  confirmedByRetrieval: boolean;
}

/** Every attempt to send this quarter's update from Alfa, newest first. */
/** The attempts at one business's update for one period, keyed by `quarterlyPeriodKey`. */
export async function listQuarterlySubmissions(companyId: string, periodKey: string): Promise<QuarterlySubmissionRow[]> {
  const rows = await getDb()
    .select({
      id: taxSubmissions.id,
      submittedAt: taxSubmissions.submittedAt,
      httpStatus: taxSubmissions.httpStatus,
      receiptId: taxSubmissions.receiptId,
      response: taxSubmissions.response,
      name: users.name,
      email: users.email,
    })
    .from(taxSubmissions)
    // users.company_id is only the company a person has open now, so it isn't filtered on.
    .leftJoin(users, eq(users.id, taxSubmissions.submittedByUserId))
    .where(
      and(
        eq(taxSubmissions.companyId, companyId),
        eq(taxSubmissions.environment, hmrcEnvironment()),
        eq(taxSubmissions.kind, "itsa_quarterly"),
        eq(taxSubmissions.periodKey, periodKey),
      ),
    )
    .orderBy(desc(taxSubmissions.submittedAt));
  return rows.map((r) => {
    const response = (r.response ?? {}) as { code?: unknown; confirmedByRetrieval?: unknown };
    return {
      id: r.id,
      submittedAt: r.submittedAt,
      httpStatus: r.httpStatus,
      receiptId: r.receiptId,
      submittedByName: r.name ?? r.email ?? null,
      code: typeof response.code === "string" ? response.code : null,
      confirmedByRetrieval: response.confirmedByRetrieval === true,
    };
  });
}
