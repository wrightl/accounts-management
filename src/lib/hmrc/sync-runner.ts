import "server-only";
import type { HmrcFraudContext } from "@/lib/hmrc/fraud-headers";
import { hmrcBatchContext } from "@/lib/hmrc/request-context";

export interface CompanySyncOptions {
  now: Date;
  concurrency: number;
  budgetMs: number;
  /** The clock the budget is measured on. */
  clock?: () => number;
  /** The log message when one company fails. */
  failureMsg: string;
}

/**
 * Run one HMRC sync per company as scheduled work (BATCH_PROCESS_DIRECT), a
 * few at a time. No new company is started once the budget is spent, so a slow
 * HMRC can't hold up the rest of the cron; those left over are synced on the
 * next run. One company's failure is logged and doesn't stop the others.
 */
export async function runCompanySyncs(
  companyIds: string[],
  syncOne: (params: {
    companyId: string;
    fraud: HmrcFraudContext;
    actorUserId: null;
    now: Date;
  }) => Promise<{ ok: boolean }>,
  options: CompanySyncOptions,
) {
  const clock = options.clock ?? Date.now;
  const started = clock();
  let next = 0;
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  let deferred = 0;

  async function worker() {
    while (next < companyIds.length) {
      if (clock() - started >= options.budgetMs) {
        deferred += companyIds.length - next;
        next = companyIds.length;
        return;
      }
      const companyId = companyIds[next++]!;
      try {
        const result = await syncOne({
          companyId,
          fraud: hmrcBatchContext({ userId: null, companyId }, options.now),
          actorUserId: null,
          now: options.now,
        });
        if (result.ok) synced++;
        else skipped++;
      } catch (e) {
        failed++;
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: options.failureMsg,
            companyId,
            error: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    }
  }

  const workers = Math.max(1, Math.min(options.concurrency, companyIds.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return { companies: companyIds.length, synced, skipped, failed, deferred };
}
