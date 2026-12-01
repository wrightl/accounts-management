import "server-only";
import { z } from "zod";
import { HmrcApiError, hmrcCall, hmrcFetch } from "@/lib/hmrc/client";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";

/**
 * Quarterly updates for Income Tax (roadmap item 19, PR 3), through HMRC's
 * Self Employment Business API 5.0: the cumulative period summary for a tax
 * year is created or replaced with PUT, and read back with GET.
 */

const API_VERSION = "5.0";

interface Call {
  nino: string;
  businessId: string;
  /** "2026-27". */
  taxYear: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  testScenario?: string;
}

const path = (c: Call) => `/individuals/business/self-employment/${c.nino}/${c.businessId}/cumulative/${c.taxYear}`;
const auditPath = (c: Call) => `/individuals/business/self-employment/{nino}/${c.businessId}/cumulative/${c.taxYear}`;

export type SubmitCumulativeOutcome =
  | { ok: true; status: number; correlationId: string | null }
  | { ok: false; status: number | null; code: string | null; message: string; correlationId: string | null; body: unknown };

/** Send the tax year's figures so far. HMRC answers 204 with no body; its correlation ID is the receipt. */
export async function submitCumulativeSummary(
  companyId: string,
  call: Call & { body: Record<string, unknown> },
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<SubmitCumulativeOutcome> {
  try {
    const result = await hmrcCall(
      companyId,
      {
        method: "PUT",
        path: path(call),
        auditPath: auditPath(call),
        apiVersion: API_VERSION,
        body: call.body,
        fraud: call.fraud,
        actorUserId: call.actorUserId,
        testScenario: call.testScenario,
      },
      options,
    );
    return { ok: true, status: result.status, correlationId: result.correlationId };
  } catch (e) {
    if (e instanceof HmrcApiError && e.status !== null) {
      return { ok: false, status: e.status, code: e.code, message: e.message, correlationId: e.correlationId, body: e.body };
    }
    throw e;
  }
}

const heldSchema = z.object({
  periodDates: z.object({ periodStartDate: z.string(), periodEndDate: z.string() }),
});

/** What HMRC holds for the tax year so far, or null when it has nothing. */
export async function fetchCumulativeSummary(
  companyId: string,
  call: Call,
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<{ periodStart: string; periodEnd: string; body: unknown } | null> {
  let body: unknown;
  try {
    body = await hmrcFetch(
      companyId,
      {
        path: path(call),
        auditPath: auditPath(call),
        apiVersion: API_VERSION,
        fraud: call.fraud,
        actorUserId: call.actorUserId,
        testScenario: call.testScenario,
      },
      options,
    );
  } catch (e) {
    if (e instanceof HmrcApiError && e.status === 404) return null;
    throw e;
  }
  const parsed = heldSchema.safeParse(body);
  if (!parsed.success) {
    throw new HmrcApiError("HMRC sent a quarterly update Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  }
  return { periodStart: parsed.data.periodDates.periodStartDate, periodEnd: parsed.data.periodDates.periodEndDate, body };
}

/** Why HMRC refused a quarterly update, in words for the owner. */
export function updateErrorMessage(outcome: { status: number | null; code: string | null; message: string }): string {
  switch (outcome.code) {
    case "RULE_EARLY_DATA_SUBMISSION_NOT_ACCEPTED":
      return "HMRC takes an update from 10 days before the quarter ends at the earliest.";
    case "RULE_SUBMISSION_END_DATE_CANNOT_MOVE_BACKWARDS":
      return "HMRC already has a later update for this tax year, which covers this quarter too.";
    case "RULE_OUTSIDE_AMENDMENT_WINDOW":
      return "This tax year can't be changed through quarterly updates any more. Changes now go in the final declaration.";
    case "RULE_END_DATE_NOT_ALIGNED_WITH_REPORTING_TYPE":
    case "RULE_START_DATE_NOT_ALIGNED_WITH_REPORTING_TYPE":
      return "HMRC expects different quarter dates for this business, for example calendar quarters. Check with HMRC again to fetch your periods.";
    case "RULE_START_DATE_NOT_ALIGNED_TO_COMMENCEMENT_DATE":
      return "HMRC expects this tax year's update to start on the date the business started trading.";
    case "RULE_TAX_YEAR_NOT_SUPPORTED":
      return "HMRC doesn't take quarterly updates for this tax year.";
    case "CLIENT_OR_AGENT_NOT_AUTHORISED":
      return "HMRC says this business isn't signed up for Making Tax Digital for Income Tax, or the connection doesn't cover it.";
    case "NO_BUSINESS_FOUND":
    case "MATCHING_RESOURCE_NOT_FOUND":
      return "HMRC doesn't recognise this business. Check with HMRC again on the Income Tax page.";
  }
  if (outcome.status === null || outcome.status >= 500) {
    return "HMRC didn't answer, so Alfa can't tell whether the update arrived. Try again: Alfa will ask HMRC first and won't send it twice.";
  }
  return `HMRC refused the update: ${outcome.message}`;
}
