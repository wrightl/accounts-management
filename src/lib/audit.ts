import "server-only";
import { and, asc, count, desc, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLog, users } from "@/db/schema";
import { type ListPaging, fetchPage } from "@/lib/list-paging";

export async function writeAudit(params: {
  companyId: string | null;
  actorUserId: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
}): Promise<void> {
  const db = getDb();
  await db.insert(auditLog).values({
    companyId: params.companyId,
    actorUserId: params.actorUserId,
    action: params.action,
    entityType: params.entityType ?? null,
    entityId: params.entityId ?? null,
    meta: params.meta ?? null,
  });
  console.info(
    JSON.stringify({
      level: "info",
      msg: "audit",
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      actorUserId: params.actorUserId,
      companyId: params.companyId,
    }),
  );
}

export type AuditFilters = {
  actorUserId?: string;
  action?: string;
  /** Inclusive UK days, `YYYY-MM-DD`. */
  from?: string;
  to?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function first(sp: Record<string, string | string[] | undefined>, key: string): string {
  const value = sp[key];
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** Filters from the URL. Values that can't be right are dropped, not errors. */
export function parseAuditFilters(
  sp: Record<string, string | string[] | undefined>,
): AuditFilters {
  const actor = first(sp, "actor");
  const action = first(sp, "action").slice(0, 200);
  const from = first(sp, "from");
  const to = first(sp, "to");
  // Round-trip so e.g. 30 Feb, which Date would roll into March, is dropped.
  const validDay = (d: string) => {
    if (!DAY.test(d)) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  };
  return {
    actorUserId: UUID.test(actor) ? actor : undefined,
    action: action || undefined,
    from: validDay(from) ? from : undefined,
    to: validDay(to) ? to : undefined,
  };
}

export function hasAuditFilters(f: AuditFilters): boolean {
  return Boolean(f.actorUserId || f.action || f.from || f.to);
}

/** The day an entry was made, in UK time. */
const ukDay = sql`(${auditLog.createdAt} at time zone 'Europe/London')::date`;

function auditWhere(companyId: string, f: AuditFilters): SQL {
  const conditions: SQL[] = [eq(auditLog.companyId, companyId)];
  if (f.actorUserId) conditions.push(eq(auditLog.actorUserId, f.actorUserId));
  if (f.action) conditions.push(eq(auditLog.action, f.action));
  if (f.from) conditions.push(sql`${ukDay} >= ${f.from}::date`);
  if (f.to) conditions.push(sql`${ukDay} <= ${f.to}::date`);
  return and(...conditions)!;
}

/** What the filter dropdowns offer: the actions and people in this company's log. */
export async function listAuditFilterOptions(companyId: string) {
  const db = getDb();
  const [actions, actors] = await Promise.all([
    db
      .selectDistinct({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.companyId, companyId))
      .orderBy(asc(auditLog.action)),
    // Not limited on users.companyId: that's only the company the person has
    // open now, and an accountant who switched away still did these things.
    db
      .selectDistinct({ id: users.id, name: users.name, email: users.email })
      .from(auditLog)
      .innerJoin(users, eq(auditLog.actorUserId, users.id))
      .where(eq(auditLog.companyId, companyId)),
  ]);
  return {
    actions: actions.map((a) => a.action),
    actors: actors
      .map((a) => ({ id: a.id, label: a.name || a.email }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

/** One page of a company's audit log, newest first. */
export async function listAuditPage(
  companyId: string,
  paging: ListPaging,
  filters: AuditFilters = {},
) {
  const db = getDb();
  const where = auditWhere(companyId, filters);
  return fetchPage(
    paging,
    async () => (await db.select({ n: count() }).from(auditLog).where(where))[0]?.n ?? 0,
    ({ limit, offset }) =>
      db
        .select({
          id: auditLog.id,
          action: auditLog.action,
          entityType: auditLog.entityType,
          entityId: auditLog.entityId,
          meta: auditLog.meta,
          createdAt: auditLog.createdAt,
          actorEmail: users.email,
          actorName: users.name,
        })
        .from(auditLog)
        .leftJoin(users, eq(auditLog.actorUserId, users.id))
        .where(where)
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
        .limit(limit)
        .offset(offset),
  );
}
