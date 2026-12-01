import "server-only";
import { z } from "zod";
import { HmrcApiError, hmrcCall } from "@/lib/hmrc/client";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";

/**
 * The end of a tax year for Income Tax (roadmap item 19, PR 5): the annual
 * submission of adjustments and allowances (Self Employment Business 5.0),
 * losses brought forward (Individual Losses 6.0) and the final declaration
 * (Individual Calculations 8.0).
 */

interface Base {
  nino: string;
  fraud: HmrcFraudContext;
  actorUserId: string | null;
  testScenario?: string;
}
type Options = { fetchImpl?: typeof fetch; now?: Date };

export type HmrcOutcome<T = null> =
  | { ok: true; status: number; correlationId: string | null; value: T }
  | { ok: false; status: number | null; code: string | null; message: string; correlationId: string | null; body: unknown };

async function call<T>(
  companyId: string,
  request: Parameters<typeof hmrcCall>[1],
  read: (body: unknown) => T,
  options: Options,
): Promise<HmrcOutcome<T>> {
  try {
    const result = await hmrcCall(companyId, request, options);
    return { ok: true, status: result.status, correlationId: result.correlationId, value: read(result.body) };
  } catch (e) {
    if (e instanceof HmrcApiError && e.status !== null) {
      return { ok: false, status: e.status, code: e.code, message: e.message, correlationId: e.correlationId, body: e.body };
    }
    throw e;
  }
}

/** Create or replace the year's adjustments and allowances for one self-employment. */
export function submitAnnualSummary(
  companyId: string,
  p: Base & { businessId: string; taxYear: string; body: Record<string, unknown> },
  options: Options = {},
) {
  return call(
    companyId,
    {
      method: "PUT",
      path: `/individuals/business/self-employment/${p.nino}/${p.businessId}/annual/${p.taxYear}`,
      auditPath: `/individuals/business/self-employment/{nino}/${p.businessId}/annual/${p.taxYear}`,
      apiVersion: "5.0",
      body: p.body,
      fraud: p.fraud,
      actorUserId: p.actorUserId,
      testScenario: p.testScenario,
    },
    () => null,
    options,
  );
}

const lossResponse = z.object({ lossId: z.string().min(1).max(64) });

/** Record a self-employment loss from an earlier year, to carry forward against later profits. */
export function createBroughtForwardLoss(
  companyId: string,
  p: Base & { businessId: string; taxYearBroughtForwardFrom: string; lossPence: number },
  options: Options = {},
) {
  return call(
    companyId,
    {
      method: "POST",
      path: `/individuals/losses/${p.nino}/brought-forward-losses/tax-year/brought-forward-from/${p.taxYearBroughtForwardFrom}`,
      auditPath: `/individuals/losses/{nino}/brought-forward-losses/tax-year/brought-forward-from/${p.taxYearBroughtForwardFrom}`,
      apiVersion: "6.0",
      body: {
        taxYearBroughtForwardFrom: p.taxYearBroughtForwardFrom,
        businessId: p.businessId,
        typeOfLoss: "self-employment",
        lossAmount: p.lossPence / 100,
      },
      fraud: p.fraud,
      actorUserId: p.actorUserId,
      testScenario: p.testScenario,
    },
    (body) => {
      const parsed = lossResponse.safeParse(body);
      if (!parsed.success) throw new HmrcApiError("HMRC sent a loss reference Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
      return parsed.data.lossId;
    },
    options,
  );
}

/** Agree to HMRC's final calculation for the year: the final declaration. HMRC answers 204. */
export function submitFinalDeclaration(
  companyId: string,
  p: Base & { taxYear: string; calculationId: string },
  options: Options = {},
) {
  return call(
    companyId,
    {
      method: "POST",
      path: `/individuals/calculations/${p.nino}/self-assessment/${p.taxYear}/${p.calculationId}/final-declaration`,
      auditPath: `/individuals/calculations/{nino}/self-assessment/${p.taxYear}/${p.calculationId}/final-declaration`,
      apiVersion: "8.0",
      fraud: p.fraud,
      actorUserId: p.actorUserId,
      testScenario: p.testScenario,
    },
    () => null,
    options,
  );
}

/** Why HMRC refused something at the year end, in words for the owner. */
export function yearEndErrorMessage(o: { status: number | null; code: string | null; message: string }): string {
  switch (o.code) {
    case "RULE_FINAL_DECLARATION_RECEIVED":
      return "HMRC already has the final declaration for this tax year.";
    case "RULE_FINAL_DECLARATION_TAX_YEAR":
    case "RULE_TAX_YEAR_NOT_ENDED":
      return "The final declaration can only be made once the tax year has ended.";
    case "RULE_FINAL_DECLARATION_IN_PROGRESS":
      return "HMRC is still working on a calculation for this year. Try again in a minute.";
    case "RULE_RECENT_SUBMISSIONS_EXIST":
    case "RULE_INCOME_SOURCES_CHANGED":
      return "HMRC has newer figures than this calculation. Ask HMRC for a new final calculation and check it again.";
    case "RULE_NO_INCOME_SUBMISSIONS_EXIST":
      return "HMRC has no figures for this year yet. Send the quarterly updates first.";
    case "RULE_INCOME_SOURCES_INVALID":
      return "HMRC can't find a valid income source for this year. Check with HMRC again on the Income Tax page.";
    case "RULE_OUTSIDE_AMENDMENT_WINDOW":
      return "This tax year can no longer be changed through Alfa.";
    case "RULE_DUPLICATE_SUBMISSION":
      return "HMRC already has a loss recorded for that year for this business.";
    case "CLIENT_OR_AGENT_NOT_AUTHORISED":
      return "HMRC says this connection doesn't cover your Income Tax. Connect to HMRC again.";
  }
  if (o.status === null || o.status >= 500) {
    return "HMRC didn't answer, so Alfa can't tell whether it arrived. Try again: Alfa checks with HMRC first and won't send it twice.";
  }
  return `HMRC refused it: ${o.message}`;
}

/** Clear the year's adjustments and allowances at HMRC, when the owner now says there are none. */
export function deleteAnnualSummary(
  companyId: string,
  p: Base & { businessId: string; taxYear: string },
  options: Options = {},
) {
  return call(
    companyId,
    {
      method: "DELETE",
      path: `/individuals/business/self-employment/${p.nino}/${p.businessId}/annual/${p.taxYear}`,
      auditPath: `/individuals/business/self-employment/{nino}/${p.businessId}/annual/${p.taxYear}`,
      apiVersion: "5.0",
      fraud: p.fraud,
      actorUserId: p.actorUserId,
      testScenario: p.testScenario,
    },
    () => null,
    options,
  );
}

const lossList = z.object({
  losses: z.array(
    z.object({
      lossId: z.string(),
      businessId: z.string(),
      typeOfLoss: z.string(),
      taxYearBroughtForwardFrom: z.string(),
    }),
  ),
});

/**
 * HMRC's self-employment losses for a business brought forward from a year,
 * to check whether an unanswered attempt arrived. Empty when HMRC has none.
 */
export async function listBroughtForwardLosses(
  companyId: string,
  p: Base & { businessId: string; taxYearBroughtForwardFrom: string },
  options: Options = {},
): Promise<Array<{ lossId: string }>> {
  const outcome = await call(
    companyId,
    {
      path: `/individuals/losses/${p.nino}/brought-forward-losses/tax-year/${p.taxYearBroughtForwardFrom}`,
      auditPath: `/individuals/losses/{nino}/brought-forward-losses/tax-year/${p.taxYearBroughtForwardFrom}`,
      query: { businessId: p.businessId, typeOfLoss: "self-employment" },
      apiVersion: "6.0",
      fraud: p.fraud,
      actorUserId: p.actorUserId,
      testScenario: p.testScenario,
    },
    (body) => {
      const parsed = lossList.safeParse(body);
      if (!parsed.success) throw new HmrcApiError("HMRC sent a list of losses Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
      return parsed.data.losses;
    },
    options,
  );
  if (outcome.ok) {
    return outcome.value.filter((l) => l.businessId === p.businessId && l.typeOfLoss === "self-employment");
  }
  if (outcome.status === 404) return [];
  throw new HmrcApiError(outcome.message, outcome.status, outcome.code, outcome.correlationId, outcome.body);
}
