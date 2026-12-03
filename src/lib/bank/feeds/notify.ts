import "server-only";
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { bankConnections, companies } from "@/db/schema";
import { formatIsoDateLong } from "@/lib/dates";
import { notify } from "@/lib/notifications/create";

/** Days before a bank's consent runs out that people are reminded. */
export const BANK_CONSENT_WARNING_DAYS = [7, 1] as const;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SETTINGS_HREF = "/settings/bank-feeds";

function bankName(name: string | null): string {
  return name ?? "your bank";
}

/**
 * Remind people to reconfirm a bank feed before its consent runs out: 7 days
 * before and again the day before. Each reminder is sent once per consent
 * period (the dedupe key carries the expiry date), so a missed daily run
 * catches up the next day and the next 90-day period gets its own reminders.
 */
export async function scanBankConsentExpiring(now: Date = new Date()): Promise<number> {
  const db = getDb();
  const furthest = new Date(now.getTime() + Math.max(...BANK_CONSENT_WARNING_DAYS) * MS_PER_DAY);
  const rows = await db.select({ id: companies.id }).from(companies).where(isNull(companies.suspendedAt));

  let created = 0;
  for (const { id: companyId } of rows) {
    const expiring = await db
      .select({
        id: bankConnections.id,
        institutionName: bankConnections.institutionName,
        consentExpiresAt: bankConnections.consentExpiresAt,
      })
      .from(bankConnections)
      .where(
        and(
          eq(bankConnections.companyId, companyId),
          isNull(bankConnections.revokedAt),
          eq(bankConnections.status, "active"),
          gt(bankConnections.consentExpiresAt, now),
          lte(bankConnections.consentExpiresAt, furthest),
        ),
      );
    for (const connection of expiring) {
      const expiresAt = connection.consentExpiresAt!;
      const daysLeft = Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / MS_PER_DAY));
      const step = Math.min(...BANK_CONSENT_WARNING_DAYS.filter((d) => daysLeft <= d));
      const expiresIso = expiresAt.toISOString().slice(0, 10);
      const name = bankName(connection.institutionName);
      const result = await notify({
        companyId,
        type: "bank_feed.consent_expiring",
        title: `Reconfirm your ${name} feed ${daysLeft === 1 ? "by tomorrow" : `within ${daysLeft} days`}`,
        body: `Your bank asks you to reconfirm Alfa's access every 90 days. It runs out on ${formatIsoDateLong(expiresIso)}, and transactions stop arriving until you reconfirm.`,
        href: `${SETTINGS_HREF}?reconfirm=${connection.id}`,
        entityType: "bank_connection",
        entityId: connection.id,
        dedupeKey: `bank_feed.consent_expiring:${connection.id}:${expiresIso}:${step}`,
      });
      created += result.created;
    }
  }
  return created;
}

export type AttentionReason = "reauth" | "expired" | "error";

const ATTENTION_COPY: Record<AttentionReason, (name: string) => { title: string; body: string }> = {
  reauth: (name) => ({
    title: `Sign in to ${name} again`,
    body: `${name} needs you to sign in again before Alfa can fetch new transactions. Nothing already imported is lost.`,
  }),
  expired: (name) => ({
    title: `Your ${name} feed has stopped`,
    body: `Alfa's 90-day access to ${name} ran out. Reconfirm it to start receiving transactions again. Nothing already imported is lost.`,
  }),
  error: (name) => ({
    title: `Your ${name} feed isn't updating`,
    body: `Alfa has been unable to fetch transactions from ${name} for a while, and Alfa support has been told. You can upload a CSV statement in the meantime.`,
  }),
};

/**
 * Tell people a feed has stopped and what to do. Called when a connection
 * moves into a state that needs them, so it's sent once per occurrence
 * (deduped on the connection, the reason and the day).
 */
export async function notifyBankFeedAttention(input: {
  companyId: string;
  connectionId: string;
  institutionName: string | null;
  reason: AttentionReason;
  now?: Date;
}): Promise<void> {
  const copy = ATTENTION_COPY[input.reason](bankName(input.institutionName));
  const day = (input.now ?? new Date()).toISOString().slice(0, 10);
  await notify({
    companyId: input.companyId,
    type: "bank_feed.attention",
    title: copy.title,
    body: copy.body,
    href: input.reason === "error" ? SETTINGS_HREF : `${SETTINGS_HREF}?reconfirm=${input.connectionId}`,
    entityType: "bank_connection",
    entityId: input.connectionId,
    dedupeKey: `bank_feed.attention:${input.connectionId}:${input.reason}:${day}`,
  });
}
