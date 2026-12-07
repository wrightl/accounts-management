import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { calendarFeeds, companies, users } from "@/db/schema";
import { clientEnv } from "@/env";
import { buildIcsCalendar, type CalendarEvent } from "@/lib/calendar/ics";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { DEADLINE_HREF, effortLabel, startByDate } from "@/lib/deadlines/effort";
import { getDeadlines } from "@/lib/deadlines/queries";
import { can, isRole, type Role } from "@/lib/roles";
import { getMembership } from "@/lib/users";

/** The permission the deadlines page needs; the feed shows the same deadlines. */
const FEED_PERMISSION = "filing:read" as const;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function appBase(): string {
  return clientEnv.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? "http://localhost:3001";
}

/** The link to paste into a calendar app. */
export function calendarFeedUrl(token: string): string {
  return `${appBase()}/api/calendar/${token}.ics`;
}

/**
 * The person's role in the company: their membership, or for someone whose
 * open company it is, the role on their user row, as sign-in uses.
 */
async function roleIn(userId: string, companyId: string): Promise<Role | null> {
  const membership = await getMembership(userId, companyId);
  if (membership) return membership.role;
  const [row] = await getDb()
    .select({ role: users.role })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.companyId, companyId)))
    .limit(1);
  return isRole(row?.role) ? row.role : null;
}

/** When this person's current link was made, or null if they have none. */
export async function activeCalendarFeed(companyId: string, userId: string): Promise<{ createdAt: Date } | null> {
  const [row] = await getDb()
    .select({ createdAt: calendarFeeds.createdAt })
    .from(calendarFeeds)
    .where(and(eq(calendarFeeds.companyId, companyId), eq(calendarFeeds.userId, userId), isNull(calendarFeeds.revokedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * A new link for this person in this company. Any link they had stops
 * working in the same transaction. The token is returned once and only its
 * hash is kept, so it can't be shown again.
 */
export async function createCalendarFeed(companyId: string, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await getDb().transaction(async (tx) => {
    await tx
      .update(calendarFeeds)
      .set({ revokedAt: new Date() })
      .where(and(eq(calendarFeeds.companyId, companyId), eq(calendarFeeds.userId, userId), isNull(calendarFeeds.revokedAt)));
    await tx.insert(calendarFeeds).values({ companyId, userId, tokenHash: hashToken(token) });
  });
  return token;
}

/** Stop this person's link without making a new one. */
export async function revokeCalendarFeed(companyId: string, userId: string): Promise<void> {
  await getDb()
    .update(calendarFeeds)
    .set({ revokedAt: new Date() })
    .where(and(eq(calendarFeeds.companyId, companyId), eq(calendarFeeds.userId, userId), isNull(calendarFeeds.revokedAt)));
}

/**
 * The calendar for a link, or null when the link is unknown or stopped, the
 * company is suspended, or the person can no longer see its deadlines. The
 * company comes from the link alone. Open tax and filing deadlines only, each
 * with its start-by day.
 */
export async function calendarForToken(token: string, now: Date = new Date()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [feed] = await getDb()
    .select({
      companyId: calendarFeeds.companyId,
      userId: calendarFeeds.userId,
      companyName: companies.name,
      suspendedAt: companies.suspendedAt,
    })
    .from(calendarFeeds)
    .innerJoin(companies, eq(companies.id, calendarFeeds.companyId))
    .where(and(eq(calendarFeeds.tokenHash, hashToken(token)), isNull(calendarFeeds.revokedAt)))
    .limit(1);
  if (!feed || feed.suspendedAt) return null;
  if (!can(await roleIn(feed.userId, feed.companyId), FEED_PERMISSION)) return null;

  const today = todayIsoDate(now);
  const { deadlines } = await getDeadlines(feed.companyId, today);
  const base = appBase();
  const events: CalendarEvent[] = [];
  for (const d of deadlines) {
    if (d.status === "done") continue;
    const key = `${d.kind}-${d.dueDate}-${feed.companyId}`;
    const where = `${base}${DEADLINE_HREF[d.kind] ?? "/deadlines"}`;
    const about = [d.period, `Takes ${effortLabel(d.kind)}.`, d.detail].filter(Boolean).join("\n");
    events.push({
      uid: `due-${key}@alfa`,
      date: d.dueDate,
      summary: `Due: ${d.label}`,
      description: about,
      url: where,
    });
    const startBy = startByDate(d.kind, d.dueDate);
    if (startBy < d.dueDate) {
      events.push({
        uid: `start-${key}@alfa`,
        date: startBy,
        summary: `Start: ${d.label} (${effortLabel(d.kind)})`,
        description: `Due ${formatIsoDateLong(d.dueDate)}.\n${about}`,
        url: where,
      });
    }
  }
  return buildIcsCalendar({ name: `${feed.companyName} deadlines`, events, now });
}
