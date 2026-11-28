import "server-only";
import { hmrcConnectEnabled } from "@/lib/hmrc/config";
import { hmrcBatchContext } from "@/lib/hmrc/request-context";
import { companiesToSyncVatObligations, syncVatObligations } from "@/lib/hmrc/vat-obligations";

/**
 * The daily cron's VAT obligations sync: every VAT registered company with an
 * active HMRC connection, as scheduled work (BATCH_PROCESS_DIRECT). One
 * company's failure is logged and doesn't stop the others.
 */
export async function syncAllVatObligations(now: Date = new Date()) {
  if (!hmrcConnectEnabled()) return { skipped: "hmrc not configured" };
  const companyIds = await companiesToSyncVatObligations();
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  for (const companyId of companyIds) {
    try {
      const result = await syncVatObligations({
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
  return { companies: companyIds.length, synced, skipped, failed };
}
