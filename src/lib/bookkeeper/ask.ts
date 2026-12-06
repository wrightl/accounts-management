import "server-only";
import { generateText, isStepCount } from "ai";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLog, companies } from "@/db/schema";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { getAssistantModel } from "@/lib/platform-settings";
import { assistantToolsFor } from "@/lib/assistant/tools/catalog";
import { toAiSdkTools } from "@/lib/assistant/tools/ai-sdk";
import { financialYearEndDate, financialYearStartDate, todayIsoDate } from "@/lib/dates";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import type { Role } from "@/lib/roles";

/** Questions a company can ask per day. */
export const DAILY_QUESTION_LIMIT = 40;
export const QUESTION_MAX_LENGTH = 500;

/**
 * AI questions used today (London calendar day), from the audit log. Asking a
 * question and telling Alfa something share the one daily allowance.
 */
export async function questionsAskedToday(companyId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.companyId, companyId),
        inArray(auditLog.action, ["ai.ask", "ai.tell"]),
        sql`(${auditLog.createdAt} at time zone 'Europe/London')::date = ${todayIsoDate()}`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Take one of today's AI questions for the company, or null when they're all
 * used. The count and the row that uses one up are made together under a lock
 * on the company row, so messages sent at once can't go over the limit. The
 * row is written before the model is called; `settleAiQuestion` fills it in.
 */
export async function claimAiQuestion(params: {
  companyId: string;
  actorUserId: string | null;
  action: "ai.ask" | "ai.tell";
  meta: Record<string, unknown>;
}): Promise<string | null> {
  const { companyId } = params;
  return getDb().transaction(async (tx) => {
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
    const [row] = await tx
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.companyId, companyId),
          inArray(auditLog.action, ["ai.ask", "ai.tell"]),
          sql`(${auditLog.createdAt} at time zone 'Europe/London')::date = ${todayIsoDate()}`,
        ),
      );
    if ((row?.n ?? 0) >= DAILY_QUESTION_LIMIT) return null;
    const [claimed] = await tx
      .insert(auditLog)
      .values({ companyId, actorUserId: params.actorUserId, action: params.action, meta: params.meta })
      .returning({ id: auditLog.id });
    return claimed!.id;
  });
}

/**
 * Record how a claimed question went. A call to the model that failed is
 * renamed `<action>_failed`, which gives the company its question back.
 */
export async function settleAiQuestion(params: {
  companyId: string;
  claimId: string;
  failedAction?: "ai.ask_failed" | "ai.tell_failed";
  meta: Record<string, unknown>;
}): Promise<void> {
  await getDb()
    .update(auditLog)
    .set({ meta: params.meta, ...(params.failedAction ? { action: params.failedAction } : {}) })
    .where(and(eq(auditLog.id, params.claimId), eq(auditLog.companyId, params.companyId)));
}

export type AnswerResult =
  | { ok: true; answer: string; sources: string[] }
  | { ok: false; error: string };

/**
 * Answer a plain-English question from the company's own figures. The model
 * can only read through the assistant tools this role may use; it can't change anything.
 */
export async function answerQuestion(
  companyId: string,
  question: string,
  role: Role,
): Promise<AnswerResult> {
  const [company] = await getDb()
    .select({
      name: companies.name,
      entityType: companies.entityType,
      fyEndMonth: companies.financialYearEndMonth,
      vatRegistered: companies.vatRegistered,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!company) return { ok: false, error: "Company not found" };

  const today = todayIsoDate();
  const isLtd = company.entityType === "limited_company";
  const sources: string[] = [];
  const { text } = await generateText({
    model: await getAssistantModel(),
    tools: toAiSdkTools(assistantToolsFor({ role, isLtd }), {
      companyId,
      recordScope: recordScopeFor(role),
      sources,
    }),
    stopWhen: isStepCount(6),
    instructions: `You are the bookkeeping assistant in Alfa, an accounting app for UK small businesses.
Answer questions about ${company.name}'s own figures, using only the tools. Never make up or estimate a number the tools didn't return.
Today is ${today}. The current financial year runs ${financialYearStartDate(company.fyEndMonth, today)} to ${financialYearEndDate(company.fyEndMonth, today)}.
The company is ${isLtd ? "a limited company" : "a sole trader"}${company.vatRegistered ? " and VAT registered" : ""}.
Calendar quarters: Q1 is January to March, and so on, unless the user says financial quarter. Say which dates you used.
Write in plain UK English, 1 to 4 short sentences, with the figure first. Use £ amounts as the tools give them.
If the data can't answer the question, say so and suggest where in the app to look. Don't give tax or legal advice beyond the figures.`,
    prompt: question,
  });

  const answer = text.trim();
  if (!answer) return { ok: false, error: "No answer came back. Try rephrasing the question." };
  return { ok: true, answer, sources: [...new Set(sources)] };
}


/**
 * Check, answer and record one question, for the web page and the phone.
 * Only `ai.ask` and `ai.tell` count towards the daily limit, so a failed call to the model
 * doesn't use up one of the company's questions.
 */
export async function askBookkeeperFor(
  ctx: { companyId: string; localUserId: string | null; role: Role },
  question: string,
): Promise<AnswerResult> {
  const { companyId } = ctx;
  const trimmed = question.trim();
  if (trimmed.length < 3) return { ok: false, error: "Type a question first." };
  if (trimmed.length > QUESTION_MAX_LENGTH) {
    return { ok: false, error: `Keep questions under ${QUESTION_MAX_LENGTH} characters.` };
  }
  if (!aiGatewayConfigured()) {
    return { ok: false, error: "AI isn't set up on this deployment yet." };
  }
  const claimId = await claimAiQuestion({
    companyId,
    actorUserId: ctx.localUserId,
    action: "ai.ask",
    meta: { question: trimmed, pending: true },
  });
  if (!claimId) {
    return {
      ok: false,
      error: `Your company has asked ${DAILY_QUESTION_LIMIT} questions today. Try again tomorrow.`,
    };
  }

  let result: AnswerResult;
  let failed = false;
  try {
    result = await answerQuestion(companyId, trimmed, ctx.role);
  } catch (e) {
    console.error("[bookkeeper] answer failed", e);
    failed = true;
    result = { ok: false, error: "Couldn't answer that just now. Try again in a moment." };
  }
  await settleAiQuestion({
    companyId,
    claimId,
    failedAction: failed ? "ai.ask_failed" : undefined,
    meta: { question: trimmed, ok: result.ok, sources: result.ok ? result.sources : [] },
  });
  return result;
}
