import "server-only";
import { hmrcConnectEnabled, hmrcItsaEnabled } from "@/lib/hmrc/config";
import { companiesToSyncItsa, syncItsaFromHmrc } from "@/lib/hmrc/itsa";
import { runCompanySyncs } from "@/lib/hmrc/sync-runner";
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
/** Income Tax runs after VAT, with less time, so the two can't hold the cron for long. */
export const ITSA_SYNC_BUDGET_MS = 30_000;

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
  return runCompanySyncs(await companiesToSyncVatObligations(), options.syncOne ?? syncVatFromHmrc, {
    now: options.now ?? new Date(),
    concurrency: options.concurrency ?? SYNC_CONCURRENCY,
    budgetMs: options.budgetMs ?? SYNC_BUDGET_MS,
    clock: options.clock,
    failureMsg: "hmrc.vat_obligations_sync_failed",
  });
}

/**
 * The daily cron's Income Tax sync: every sole trader with a National
 * Insurance number and an active connection that covers Income Tax.
 */
export async function syncAllItsa(
  options: {
    now?: Date;
    concurrency?: number;
    budgetMs?: number;
    clock?: () => number;
    syncOne?: typeof syncItsaFromHmrc;
  } = {},
) {
  if (!hmrcItsaEnabled()) return { skipped: "income tax not switched on" };
  return runCompanySyncs(await companiesToSyncItsa(), options.syncOne ?? syncItsaFromHmrc, {
    now: options.now ?? new Date(),
    concurrency: options.concurrency ?? SYNC_CONCURRENCY,
    budgetMs: options.budgetMs ?? ITSA_SYNC_BUDGET_MS,
    clock: options.clock,
    failureMsg: "hmrc.itsa_sync_failed",
  });
}
