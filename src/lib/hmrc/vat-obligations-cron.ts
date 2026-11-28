import "server-only";
import { hmrcConnectEnabled } from "@/lib/hmrc/config";
import { hmrcBatchContext } from "@/lib/hmrc/request-context";
import { syncVatFromHmrc } from "@/lib/hmrc/vat-account";
import { companiesToSyncVatObligations } from "@/lib/hmrc/vat-obligations";

/** How many companies are synced at once. */
export const SYNC_CONCURRENCY = 4;
/**
 * No new company is started after this long, so a slow HMRC can't hold up
 * the notification scanners that run after the sync. Companies left over
 * keep their last periods and are synced on the next run.
 */
export const SYNC_BUDGET_MS = 60_000;

/**
 * The daily cron's VAT sync (periods, then what's owed and paid): every VAT registered company with an
 * active HMRC connection, as scheduled work (BATCH_PROCESS_DIRECT). One
 * company's failure is logged and doesn't stop the others.
 */
export async function syncAllVatObligations(
  options: {
    now?: Date;
    concurrency?: number;
    budgetMs?: number;
    /** For tests: the clock the budget is measured on. */
    clock?: () => number;
    /** For tests: replaces the HMRC call for one company. */
    syncOne?: typeof syncVatFromHmrc;
  } = {},
) {
  if (!hmrcConnectEnabled()) return { skipped: "hmrc not configured" };
  const now = options.now ?? new Date();
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? SYNC_BUDGET_MS;
  const syncOne = options.syncOne ?? syncVatFromHmrc;
  const companyIds = await companiesToSyncVatObligations();
  const started = clock();
  let next = 0;
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  let deferred = 0;

  async function worker() {
    while (next < companyIds.length) {
      if (clock() - started >= budgetMs) {
        deferred += companyIds.length - next;
        next = companyIds.length;
        return;
      }
      const companyId = companyIds[next++]!;
      try {
        const result = await syncOne({
          companyId,
          fraud: hmrcBatchContext({ userId: null, companyId }, now),
          actorUserId: null,
          now,
        });
        if (result.ok) synced++;
        else skipped++;
      } catch (e) {
        failed++;
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "hmrc.vat_obligations_sync_failed",
            companyId,
            error: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    }
  }

  const workers = Math.max(1, Math.min(options.concurrency ?? SYNC_CONCURRENCY, companyIds.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return { companies: companyIds.length, synced, skipped, failed, deferred };
}
