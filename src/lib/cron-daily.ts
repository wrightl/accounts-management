import "server-only";
import { generateRecurringInvoices } from "@/lib/invoices/recurring-generate";
import { drainSendJobs, enqueueOverdueReminders } from "@/lib/outbox";
import { updatePlatformSettings } from "@/lib/platform-settings";
import { purgeOldPlatformLogs } from "@/lib/platform-log";

/**
 * The daily cron's work, shared by the scheduled route and the platform
 * "Run daily cron" button so a manual run does exactly what the schedule does.
 * Notification and digest steps dedupe, so running twice in a day is safe.
 */
export async function runDailyCron() {
  const recurring = await generateRecurringInvoices();

  let reminders: Record<string, unknown> = { skipped: "no database" };
  let purged = 0;
  let abandonedImports = 0;
  let rateLimitBuckets = 0;
  let billingEmails: Record<string, unknown> = { skipped: "no database" };
  let notifications: Record<string, unknown> = { skipped: "no database" };
  let weeklyClose: Record<string, unknown> = { skipped: "no database" };
  let monthSummaries: Record<string, unknown> = { skipped: "no database" };
  let vatObligations: Record<string, unknown> = { skipped: "no database" };
  let incomeTax: Record<string, unknown> = { skipped: "no database" };
  let demoCopies: Record<string, unknown> = { skipped: "no database" };
  let bankFeeds: Record<string, unknown> = { skipped: "no database" };

  if (process.env.DATABASE_URL) {
    const queued = await enqueueOverdueReminders();
    const drained = await drainSendJobs();
    reminders = { queued, ...drained };
    purged = await purgeOldPlatformLogs(90);
    const { purgeOldRateLimitBuckets } = await import("@/lib/rate-limit");
    rateLimitBuckets = await purgeOldRateLimitBuckets();
    const { purgeAbandonedImports } = await import("@/lib/invoices/import/purge");
    abandonedImports = await purgeAbandonedImports();
    // Prospects' demo copies past their expiry; the people keep their accounts.
    const { expireDemoCopies } = await import("@/lib/demo/copy");
    demoCopies = await expireDemoCopies();
    const { processBillingLifecycleEmails } = await import("@/lib/billing/emails");
    billingEmails = await processBillingLifecycleEmails();
    // Before the notification scanners, so deadline reminders use HMRC's VAT and Income Tax dates.
    const { syncAllItsa, syncAllVatObligations } = await import("@/lib/hmrc/vat-obligations-cron");
    vatObligations = await syncAllVatObligations();
    incomeTax = await syncAllItsa();
    // Before the notification scanners, so a consent that lapsed today is
    // reported as stopped rather than as about to expire.
    const { syncAllBankFeeds } = await import("@/lib/bank/feeds/scheduled");
    bankFeeds = { ...(await syncAllBankFeeds()) };
    const { runNotificationScanners } = await import("@/lib/notifications");
    notifications = await runNotificationScanners();
    const { sendWeeklyCloseDigests } = await import("@/lib/close/digest");
    weeklyClose = await sendWeeklyCloseDigests();
    // Its own time budget, and a failure here mustn't stop the heartbeat below.
    try {
      const { runMonthlySummaries } = await import("@/lib/month-summary/summaries");
      monthSummaries = await runMonthlySummaries();
    } catch (error) {
      monthSummaries = { error: error instanceof Error ? error.message : String(error) };
    }
    await updatePlatformSettings({ lastCronDailyAt: new Date() });
  }

  return {
    recurring,
    reminders,
    purged,
    rateLimitBuckets,
    abandonedImports,
    billingEmails,
    notifications,
    weeklyClose,
    monthSummaries,
    vatObligations,
    incomeTax,
    demoCopies,
    bankFeeds,
  };
}
