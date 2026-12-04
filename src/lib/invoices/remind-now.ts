import "server-only";
import { and, desc, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, companies, invoices, sendJobs } from "@/db/schema";
import { getInvoiceDetail } from "@/lib/invoices/queries";
import { storedStatus, todayIsoDate } from "@/lib/invoices/status";
import { processSendJob } from "@/lib/outbox";
import { dueReminderStep } from "@/lib/reminders/schedule";

/** At most one reminder a day for an invoice, however it's sent. */
const REMINDER_GAP_MS = 24 * 60 * 60 * 1000;

export type RemindNowResult =
  | { ok: true; to: string; jobId: string; step: number | null }
  | { ok: false; error: string };

/** Reminders that actually went to the client in the last day. */
function sentRecently(companyId: string, invoiceIds: string[], now: Date) {
  return and(
    eq(sendJobs.companyId, companyId),
    inArray(sendJobs.invoiceId, invoiceIds),
    eq(sendJobs.kind, "invoice_remind"),
    eq(sendJobs.status, "sent"),
    // A job closed without sending (paid meanwhile) records why in lastError.
    isNull(sendJobs.lastError),
    gt(sendJobs.sentAt, new Date(now.getTime() - REMINDER_GAP_MS)),
  );
}

/** The company's invoices sent a reminder in the last day, from this list. */
export async function recentlyReminded(
  companyId: string,
  invoiceIds: string[],
  now = new Date(),
): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const rows = await getDb()
    .selectDistinct({ invoiceId: sendJobs.invoiceId })
    .from(sendJobs)
    .where(sentRecently(companyId, invoiceIds, now));
  return new Set(rows.map((r) => r.invoiceId));
}

/**
 * The company's overdue invoices that can be sent a reminder now: chasing is
 * on, the client has an email address and none went in the last day.
 */
export async function remindableInvoiceIds(companyId: string, invoiceIds: string[]): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ id: invoices.id })
    .from(invoices)
    .innerJoin(clients, and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId)))
    .where(
      and(
        eq(invoices.companyId, companyId),
        inArray(invoices.id, invoiceIds),
        eq(invoices.status, "sent"),
        eq(invoices.chaseEnabled, true),
        isNotNull(clients.email),
      ),
    );
  const recent = await recentlyReminded(companyId, rows.map((r) => r.id));
  return new Set(rows.map((r) => r.id).filter((id) => !recent.has(id)));
}

/**
 * What to tell the person once the outbox has had the job. Only a job marked
 * sent with no note actually emailed the client. A job still pending failed
 * this time and the outbox will try it again, so say so rather than "didn't
 * send", which would be wrong once the retry goes.
 */
export function reminderOutcome(
  job: { status: string; lastError: string | null } | undefined,
): { ok: true } | { ok: false; error: string } {
  // The outbox deletes a job when chasing was turned off before it went.
  if (!job) return { ok: false, error: "Chasing is off for this invoice. Turn it on to send a reminder." };
  if (job.status === "sent") {
    return job.lastError === null ? { ok: true } : { ok: false, error: "That invoice has been paid." };
  }
  if (job.status === "pending") {
    return { ok: false, error: "The reminder didn't go yet. Alfa will try again in a few minutes." };
  }
  return { ok: false, error: "The reminder couldn't be sent. Try again later or contact support." };
}

/**
 * Email the client a payment reminder now, rather than waiting for the next
 * step of the company's schedule. When the schedule's latest step hasn't gone
 * yet, this counts as it, so the client doesn't get the same reminder twice.
 */
export async function sendReminderNow(
  companyId: string,
  invoiceId: string,
  actorUserId: string,
): Promise<RemindNowResult> {
  const detail = await getInvoiceDetail(companyId, invoiceId);
  if (!detail) return { ok: false, error: "Invoice not found" };
  const { invoice } = detail;
  const today = todayIsoDate();
  if (storedStatus(invoice.status) !== "sent") {
    return { ok: false, error: "Only a sent invoice can be chased." };
  }
  if (!invoice.dueDate || invoice.dueDate >= today) {
    return { ok: false, error: "That invoice isn't overdue yet." };
  }
  if (detail.balanceMinor <= 0) return { ok: false, error: "That invoice has been paid." };
  if (!invoice.chaseEnabled) {
    return { ok: false, error: "Chasing is off for this invoice. Turn it on to send a reminder." };
  }
  if (!detail.client.email) return { ok: false, error: "Client has no email address" };

  const db = getDb();
  const [company] = await db
    .select({ schedule: companies.reminderScheduleDays })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const reached = dueReminderStep({
    schedule: company?.schedule ?? [],
    dueDate: invoice.dueDate,
    issueDate: invoice.issueDate,
    today,
  });
  let step: number | null = null;
  if (reached !== null) {
    const [done] = await db
      .select({ id: sendJobs.id })
      .from(sendJobs)
      .where(
        and(
          eq(sendJobs.companyId, companyId),
          eq(sendJobs.invoiceId, invoiceId),
          eq(sendJobs.kind, "invoice_remind"),
          eq(sendJobs.reminderStep, reached),
        ),
      )
      .orderBy(desc(sendJobs.createdAt))
      .limit(1);
    if (!done) step = reached;
  }

  // Check and claim under a lock on the invoice, so two taps at once (or a
  // tap and the scheduled reminder) can't both decide to send.
  const claim = await db.transaction(async (tx) => {
    await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.companyId, companyId)))
      .for("update");
    const [recent] = await tx
      .select({ id: sendJobs.id })
      .from(sendJobs)
      .where(sentRecently(companyId, [invoiceId], new Date()))
      .limit(1);
    if (recent) return null;
    // One already waiting to go is sent rather than a second queued beside it.
    const [waiting] = await tx
      .select({ id: sendJobs.id, step: sendJobs.reminderStep })
      .from(sendJobs)
      .where(
        and(
          eq(sendJobs.companyId, companyId),
          eq(sendJobs.invoiceId, invoiceId),
          eq(sendJobs.kind, "invoice_remind"),
          eq(sendJobs.status, "pending"),
        ),
      )
      .limit(1);
    // Its step is what goes to the client, so that's the one to record.
    if (waiting) return { jobId: waiting.id, step: waiting.step };
    const [created] = await tx
      .insert(sendJobs)
      .values({
        companyId,
        kind: "invoice_remind",
        invoiceId,
        actorUserId,
        status: "pending",
        reminderStep: step,
      })
      .returning({ id: sendJobs.id });
    return { jobId: created!.id, step };
  });
  if (!claim) {
    return { ok: false, error: "A reminder went to them in the last day. Try again tomorrow." };
  }

  const delivered = await processSendJob(claim.jobId);
  if (!delivered.ok && delivered.error === "Send job is already being processed") {
    return { ok: false, error: "A reminder is already on its way to them." };
  }
  // The outbox says ok for a job it closed without emailing, so go by the job itself.
  const [job] = await db
    .select({ status: sendJobs.status, lastError: sendJobs.lastError })
    .from(sendJobs)
    .where(and(eq(sendJobs.id, claim.jobId), eq(sendJobs.companyId, companyId)))
    .limit(1);
  const outcome = reminderOutcome(job);
  if (!outcome.ok) return outcome;
  return { ok: true, to: detail.client.email, jobId: claim.jobId, step: claim.step };
}
