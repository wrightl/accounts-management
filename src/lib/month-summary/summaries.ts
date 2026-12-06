import "server-only";
import { generateText } from "ai";
import { and, asc, eq, exists, isNull, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, monthlySummaries } from "@/db/schema";
import { BULK_MODEL, aiGatewayConfigured } from "@/lib/ai/models";
import { todayIsoDate } from "@/lib/dates";
import { getUpcomingDeadlines } from "@/lib/deadlines/queries";
import { aiCallAllowed } from "@/lib/demo/guard";
import { getDashboardKpis } from "@/lib/invoices/queries";
import {
  fillAiWording,
  hasActivity,
  monthName,
  monthRange,
  nextStep,
  previousMonth,
  summaryDraft,
  templateSummary,
  type MonthFigures,
  type SummaryDraft,
} from "@/lib/month-summary/compose";
import { notify } from "@/lib/notifications/create";
import { getExpenseByCategory, getProfitAndLoss } from "@/lib/reports/queries";

/** Summaries are made in the first days of the month, so a missed run catches up. */
export const SUMMARY_DAYS = 7;

/** How long one daily run spends on summaries; the rest wait for the next day. */
export const SUMMARY_BUDGET_MS = 60_000;

/**
 * The month's figures, from the same queries as the Reports page (profit)
 * and the Overview (what clients owe), so the summary can't disagree with
 * either.
 */
export async function monthFigures(companyId: string, month: string, today: string): Promise<MonthFigures> {
  const range = monthRange(month);
  const before = monthRange(previousMonth(month));
  const [pnl, previous, kpis, costs, deadlines] = await Promise.all([
    getProfitAndLoss(companyId, range.from, range.to),
    getProfitAndLoss(companyId, before.from, before.to),
    getDashboardKpis(companyId),
    getExpenseByCategory(companyId, range.from, range.to),
    getUpcomingDeadlines(companyId, 30, today),
  ]);
  const top = costs[0];
  const next = deadlines.find((d) => d.daysLeft >= 0);
  return {
    month,
    monthName: monthName(month),
    previousMonthName: monthName(previousMonth(month)),
    inPence: pnl.incomePence + pnl.otherIncomePence,
    outPence: pnl.expensePence,
    profitPence: pnl.profitPence,
    previousProfitPence: previous.profitPence,
    outstandingPence: kpis.outstandingPence,
    outstandingCount: kpis.outstandingCount,
    overduePence: kpis.overduePence,
    topCost: top && top.totalPence > 0 ? { category: top.category, pence: top.totalPence } : null,
    nextDeadline: next ? { label: next.label, dueDate: next.dueDate } : null,
  };
}

/**
 * The AI's wording of the fixed sentences with the figures put in, or null
 * when AI isn't set up, the call fails, or the wording doesn't keep every
 * placeholder in its place (see {@link fillAiWording}). The AI only rewords:
 * it is given the sentences with placeholders, never the figures or the books.
 */
export async function aiWording(companyId: string, draft: SummaryDraft): Promise<string | null> {
  if (!aiGatewayConfigured() || !(await aiCallAllowed(companyId))) return null;
  try {
    const { text } = await generateText({
      model: BULK_MODEL,
      instructions: `You reword a short monthly summary for the owner of a UK small business so it reads naturally when read aloud.
Write 3 to 5 sentences of plain UK English, speaking to the owner as "you". Use no accounting jargon.
Each word in curly brackets, such as {money_in}, stands for an amount the app fills in. Keep every one exactly as written, once each, in the same order, and keep the meaning of the words around it.
Write no numbers or £ signs yourself, add no other facts, and give no advice.
Reply with the summary only.`,
      prompt: draft.sentences.join(" "),
    });
    const worded = text.trim().replace(/\s+/g, " ");
    if (!worded || worded.length > 600) return null;
    return fillAiWording(worded, draft);
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "month_summary.ai_failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

/**
 * Make a company's summary for a month, once, and make sure it is sent. The
 * wording is settled before the row is written, so the stored text is final.
 * The insert claims the month; a run that finds the row already there still
 * sends the notification, because the run that wrote it may have stopped
 * before sending. notify's dedupe key means nobody gets it twice.
 */
export async function makeMonthSummary(
  companyId: string,
  month: string,
  today: string = todayIsoDate(),
): Promise<"made" | "exists" | "quiet"> {
  const db = getDb();
  const storedRow = () =>
    db
      .select({ id: monthlySummaries.id, text: monthlySummaries.text })
      .from(monthlySummaries)
      .where(and(eq(monthlySummaries.companyId, companyId), eq(monthlySummaries.month, month)))
      .limit(1)
      .then((rows) => rows[0]);

  // Saves asking the AI again; the insert below is what decides.
  let stored = await storedRow();
  let result: "made" | "exists" = "exists";
  if (!stored) {
    const figures = await monthFigures(companyId, month, today);
    if (!hasActivity(figures)) return "quiet";
    const worded = await aiWording(companyId, summaryDraft(figures));
    const text = worded ? `${worded} ${nextStep(figures)}` : templateSummary(figures);
    const [claimed] = await db
      .insert(monthlySummaries)
      .values({ companyId, month, text, figures, source: worded ? "ai" : "template" })
      .onConflictDoNothing()
      .returning({ id: monthlySummaries.id, text: monthlySummaries.text });
    if (claimed) result = "made";
    stored = claimed ?? (await storedRow());
  }
  if (!stored) return "exists";

  await notify({
    companyId,
    type: "month.summary",
    title: `Your ${monthName(month)} explained`,
    body: stored.text,
    href: "/dashboard#month-summary",
    entityType: "monthly_summary",
    entityId: stored.id,
    dedupeKey: `month.summary:${companyId}:${month}`,
    awaitEmail: true,
  });
  return result;
}

/**
 * The daily job's part: in the first {@link SUMMARY_DAYS} days of a month,
 * each company that was set up before the month began gets last month's
 * summary if it hasn't one. Companies still without one go first, and a run
 * stops after its time budget; the next day's run does the rest.
 */
export async function runMonthlySummaries(
  today: string = todayIsoDate(),
  options: { budgetMs?: number; clock?: () => number } = {},
) {
  const counts = { made: 0, quiet: 0, failed: 0, deferred: 0 };
  if (Number(today.slice(8, 10)) > SUMMARY_DAYS) return counts;
  const clock = options.clock ?? Date.now;
  const budget = options.budgetMs ?? SUMMARY_BUDGET_MS;
  const started = clock();
  const month = previousMonth(today.slice(0, 7));
  const db = getDb();
  const done = exists(
    db
      .select({ id: monthlySummaries.id })
      .from(monthlySummaries)
      .where(and(eq(monthlySummaries.companyId, companies.id), eq(monthlySummaries.month, month))),
  );
  const rows = await db
    .select({ id: companies.id })
    .from(companies)
    .where(and(isNull(companies.suspendedAt), lt(companies.createdAt, new Date(`${today.slice(0, 7)}-01T00:00:00Z`))))
    .orderBy(asc(done), asc(companies.createdAt));
  for (const [i, company] of rows.entries()) {
    if (clock() - started >= budget) {
      counts.deferred = rows.length - i;
      break;
    }
    try {
      const result = await makeMonthSummary(company.id, month, today);
      if (result === "made") counts.made += 1;
      if (result === "quiet") counts.quiet += 1;
    } catch (error) {
      counts.failed += 1;
      console.error(
        JSON.stringify({
          level: "error",
          msg: "month_summary.failed",
          companyId: company.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
  return counts;
}

/** Last month's summary, shown on the Overview through this month. */
export async function latestMonthSummary(companyId: string, today: string = todayIsoDate()) {
  const month = previousMonth(today.slice(0, 7));
  const [row] = await getDb()
    .select({ month: monthlySummaries.month, text: monthlySummaries.text })
    .from(monthlySummaries)
    .where(and(eq(monthlySummaries.companyId, companyId), eq(monthlySummaries.month, month)))
    .limit(1);
  return row ? { ...row, monthName: monthName(row.month) } : null;
}
