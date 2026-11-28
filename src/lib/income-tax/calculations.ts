import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { itsaCalculations } from "@/db/schema";
import { HmrcApiError, hmrcFetch } from "@/lib/hmrc/client";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { summariseCalculation, type CalculationSummary } from "@/lib/income-tax/calculation";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";

/**
 * HMRC's Self Assessment tax calculations (roadmap item 19, PR 4), through
 * the Individual Calculations API 8.0. Alfa asks for one after each quarterly
 * update; HMRC works it out in the background, so the result is fetched a few
 * seconds later and kept.
 */

const API_VERSION = "8.0";
/** HMRC asks for at least five seconds between asking and fetching. */
export const CALCULATION_WAIT_MS = 5_000;

export type CalculationType = "in-year" | "intent-to-finalise";

const triggerResponse = z.object({ calculationId: z.string().min(1).max(64) });

export type TriggerResult =
  | { ok: true; calculationId: string }
  | { ok: false; error: string; code: string | null };

/** Why HMRC wouldn't start a calculation, in words for the owner. */
export function triggerErrorMessage(code: string | null, message: string): string {
  switch (code) {
    case "RULE_NO_INCOME_SUBMISSIONS_EXIST":
      return "HMRC has no figures for this tax year yet. Send a quarterly update first.";
    case "RULE_CALCULATION_IN_PROGRESS":
      return "HMRC is already working out a calculation. Try again in a minute.";
    case "RULE_FINAL_DECLARATION_RECEIVED":
      return "HMRC already has the final declaration for this tax year.";
    case "RULE_TAX_YEAR_NOT_ENDED":
      return "The tax year hasn't ended yet.";
    case "RULE_RECENT_SUBMISSIONS_EXIST":
    case "RULE_INCOME_SOURCES_CHANGED":
      return "HMRC has newer figures than the last calculation. Ask for a new one.";
    case "CLIENT_OR_AGENT_NOT_AUTHORISED":
      return "HMRC says this connection doesn't cover your Income Tax. Connect to HMRC again.";
  }
  return `HMRC wouldn't work out a calculation: ${message}`;
}

/** Ask HMRC to work out the tax for a year, and keep the request so the result can be fetched. */
export async function triggerItsaCalculation(params: {
  companyId: string;
  userId: string | null;
  taxYear: string;
  type: CalculationType;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<TriggerResult> {
  const { companyId } = params;
  const now = params.now ?? new Date();
  const { nino } = await getIncomeTaxSettings(companyId);
  if (!nino) return { ok: false, error: "Add your National Insurance number on the Income Tax page first.", code: null };
  let body: unknown;
  try {
    body = await hmrcFetch(
      companyId,
      {
        method: "POST",
        path: `/individuals/calculations/${nino}/self-assessment/${params.taxYear}/trigger/${params.type}`,
        auditPath: `/individuals/calculations/{nino}/self-assessment/${params.taxYear}/trigger/${params.type}`,
        apiVersion: API_VERSION,
        fraud: params.fraud,
        actorUserId: params.userId,
        testScenario: params.testScenario,
      },
      { fetchImpl: params.fetchImpl, now },
    );
  } catch (e) {
    if (e instanceof HmrcApiError && e.status !== null && e.status < 500) {
      return { ok: false, error: triggerErrorMessage(e.code, e.message), code: e.code };
    }
    throw e;
  }
  const parsed = triggerResponse.safeParse(body);
  if (!parsed.success) throw new HmrcApiError("HMRC sent a calculation reference Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  await getDb()
    .insert(itsaCalculations)
    .values({
      companyId,
      environment: hmrcEnvironment(),
      taxYear: params.taxYear,
      calculationId: parsed.data.calculationId,
      calculationType: params.type,
      triggeredAt: now,
      triggeredByUserId: params.userId,
    })
    .onConflictDoNothing();
  return { ok: true, calculationId: parsed.data.calculationId };
}

export interface StoredCalculation {
  calculationId: string;
  taxYear: string;
  calculationType: string;
  triggeredAt: Date;
  retrievedAt: Date | null;
  summary: CalculationSummary | null;
}

/** The latest calculation Alfa asked for, for a tax year or any. */
export async function getLatestCalculation(
  companyId: string,
  options: { taxYear?: string; type?: CalculationType } = {},
): Promise<StoredCalculation | null> {
  const [row] = await getDb()
    .select({
      calculationId: itsaCalculations.calculationId,
      taxYear: itsaCalculations.taxYear,
      calculationType: itsaCalculations.calculationType,
      triggeredAt: itsaCalculations.triggeredAt,
      retrievedAt: itsaCalculations.retrievedAt,
      summary: itsaCalculations.summary,
    })
    .from(itsaCalculations)
    .where(
      and(
        eq(itsaCalculations.companyId, companyId),
        eq(itsaCalculations.environment, hmrcEnvironment()),
        options.taxYear ? eq(itsaCalculations.taxYear, options.taxYear) : undefined,
        options.type ? eq(itsaCalculations.calculationType, options.type) : undefined,
      ),
    )
    .orderBy(desc(itsaCalculations.triggeredAt))
    .limit(1);
  if (!row) return null;
  return { ...row, summary: (row.summary as unknown as CalculationSummary | null) ?? null };
}

export type RefreshResult =
  | { status: "ready"; summary: CalculationSummary }
  | { status: "pending" }
  | { status: "not_found" };

/**
 * Fetch the result of a calculation still pending. Before HMRC has finished,
 * or within HMRC's five seconds, it stays pending and nothing is called.
 */
export async function refreshItsaCalculation(params: {
  companyId: string;
  userId: string | null;
  calculationId: string;
  fraud: HmrcFraudContext;
  now?: Date;
  fetchImpl?: typeof fetch;
  testScenario?: string;
}): Promise<RefreshResult> {
  const { companyId } = params;
  const now = params.now ?? new Date();
  const environment = hmrcEnvironment();
  const db = getDb();
  const [row] = await db
    .select({
      taxYear: itsaCalculations.taxYear,
      triggeredAt: itsaCalculations.triggeredAt,
      retrievedAt: itsaCalculations.retrievedAt,
      summary: itsaCalculations.summary,
    })
    .from(itsaCalculations)
    .where(
      and(
        eq(itsaCalculations.companyId, companyId),
        eq(itsaCalculations.environment, environment),
        eq(itsaCalculations.calculationId, params.calculationId),
      ),
    )
    .limit(1);
  if (!row) return { status: "not_found" };
  if (row.retrievedAt && row.summary) return { status: "ready", summary: row.summary as unknown as CalculationSummary };
  if (now.getTime() - row.triggeredAt.getTime() < CALCULATION_WAIT_MS) return { status: "pending" };

  const { nino } = await getIncomeTaxSettings(companyId);
  if (!nino) return { status: "pending" };
  let body: unknown;
  try {
    body = await hmrcFetch(
      companyId,
      {
        path: `/individuals/calculations/${nino}/self-assessment/${row.taxYear}/${params.calculationId}`,
        auditPath: `/individuals/calculations/{nino}/self-assessment/${row.taxYear}/${params.calculationId}`,
        apiVersion: API_VERSION,
        fraud: params.fraud,
        actorUserId: params.userId,
        testScenario: params.testScenario,
      },
      { fetchImpl: params.fetchImpl, now },
    );
  } catch (e) {
    // HMRC hasn't finished: it answers not found until the result is ready.
    if (e instanceof HmrcApiError && e.status === 404) return { status: "pending" };
    throw e;
  }
  const summary = summariseCalculation(body);
  if (!summary) throw new HmrcApiError("HMRC sent a tax calculation Alfa couldn't read.", null, "UNREADABLE_RESPONSE");
  await db
    .update(itsaCalculations)
    .set({ retrievedAt: now, summary: summary as unknown as Record<string, unknown> })
    .where(
      and(
        eq(itsaCalculations.companyId, companyId),
        eq(itsaCalculations.environment, environment),
        eq(itsaCalculations.calculationId, params.calculationId),
        isNull(itsaCalculations.retrievedAt),
      ),
    );
  return { status: "ready", summary };
}
