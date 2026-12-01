import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, deadlineFilings, users, vatReturnPreparations } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { getStoredVatObligations } from "@/lib/hmrc/vat-obligations";
import { addDays } from "@/lib/ledger/corporation-tax";
import { vatDueDate, vatQuarterFor } from "@/lib/safe-to-pay/calc";

/**
 * The VAT return periods the VAT returns page lists (roadmap item 18, PR 3):
 * HMRC's own once the company is connected and synced, otherwise quarters
 * worked out from the quarter end month in Deadlines, which can be reviewed
 * but not submitted.
 */

export type VatReturnPeriodStatus = "in_progress" | "open" | "filed";

export interface VatReturnPeriod {
  /** Used in the page address: "2026-10-01_2026-12-31". */
  slug: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  /** HMRC's key, needed to submit; null for a worked-out quarter. */
  periodKey: string | null;
  source: "hmrc" | "calculated";
  /** In progress until the period ends; filed once HMRC (or, for worked-out quarters, someone in Alfa) says so. */
  status: VatReturnPeriodStatus;
  /** When HMRC received the return, or when it was marked done in Deadlines. */
  filedOn: string | null;
}

/** How many past worked-out quarters to list, besides the current one. */
const CALCULATED_QUARTERS = 4;

export function periodSlug(p: { periodStart: string; periodEnd: string }): string {
  return `${p.periodStart}_${p.periodEnd}`;
}

export function parsePeriodSlug(slug: string): { periodStart: string; periodEnd: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(slug);
  if (!m || m[1]! > m[2]!) return null;
  return { periodStart: m[1]!, periodEnd: m[2]! };
}

export async function listVatReturnPeriods(
  companyId: string,
  today: string = todayIsoDate(),
): Promise<{ periods: VatReturnPeriod[]; source: "hmrc" | "calculated"; syncedAt: Date | null }> {
  const stored = await getStoredVatObligations(companyId);
  if (stored) {
    const periods = stored.obligations
      .map((o) => ({
        slug: periodSlug(o),
        periodStart: o.periodStart,
        periodEnd: o.periodEnd,
        dueDate: o.dueDate,
        periodKey: o.periodKey,
        source: "hmrc" as const,
        status:
          o.status === "fulfilled"
            ? ("filed" as const)
            : o.periodEnd >= today
              ? ("in_progress" as const)
              : ("open" as const),
        filedOn: o.status === "fulfilled" ? (o.receivedOn ?? o.dueDate) : null,
      }))
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
    return { periods, source: "hmrc", syncedAt: stored.syncedAt };
  }

  const db = getDb();
  const [company] = await db
    .select({ quarterEndMonth: companies.vatQuarterEndMonth })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const filings = await db
    .select({ dueDate: deadlineFilings.dueDate, filedOn: deadlineFilings.filedOn })
    .from(deadlineFilings)
    .where(and(eq(deadlineFilings.companyId, companyId), eq(deadlineFilings.kind, "vat_return")));
  const filedByDue = new Map(filings.map((f) => [f.dueDate, f.filedOn]));

  const periods: VatReturnPeriod[] = [];
  let quarter = vatQuarterFor(today, company?.quarterEndMonth ?? 3);
  for (let i = 0; i <= CALCULATED_QUARTERS; i++) {
    const dueDate = vatDueDate(quarter.end);
    const filedOn = filedByDue.get(dueDate) ?? null;
    periods.push({
      slug: periodSlug({ periodStart: quarter.start, periodEnd: quarter.end }),
      periodStart: quarter.start,
      periodEnd: quarter.end,
      dueDate,
      periodKey: null,
      source: "calculated",
      status: filedOn ? "filed" : quarter.end >= today ? "in_progress" : "open",
      filedOn,
    });
    quarter = vatQuarterFor(addDays(quarter.start, -1), company?.quarterEndMonth ?? 3);
  }
  return { periods, source: "calculated", syncedAt: null };
}

/** One listed period by its slug, or null when the company has no such period. */
export async function findVatReturnPeriod(companyId: string, slug: string, today?: string) {
  if (!parsePeriodSlug(slug)) return null;
  const { periods } = await listVatReturnPeriods(companyId, today);
  return periods.find((p) => p.slug === slug) ?? null;
}

/** Slugs of the periods with a prepared return. */
export async function listPreparedPeriodSlugs(companyId: string): Promise<Set<string>> {
  const rows = await getDb()
    .select({ periodStart: vatReturnPreparations.periodStart, periodEnd: vatReturnPreparations.periodEnd })
    .from(vatReturnPreparations)
    .where(eq(vatReturnPreparations.companyId, companyId));
  return new Set(rows.map(periodSlug));
}

export async function getVatReturnPreparation(companyId: string, period: { periodStart: string; periodEnd: string }) {
  const [row] = await getDb()
    .select({
      boxes: vatReturnPreparations.boxes,
      note: vatReturnPreparations.note,
      preparedAt: vatReturnPreparations.preparedAt,
      preparedByName: users.name,
      preparedByEmail: users.email,
    })
    .from(vatReturnPreparations)
    // Not filtered on users.companyId: an accountant who prepared the return
    // may have another company open now. See JOIN_UNCHECKED in eslint-rules/tenant-scope.mjs.
    .leftJoin(users, eq(users.id, vatReturnPreparations.preparedByUserId))
    .where(
      and(
        eq(vatReturnPreparations.companyId, companyId),
        eq(vatReturnPreparations.periodStart, period.periodStart),
        eq(vatReturnPreparations.periodEnd, period.periodEnd),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    boxes: row.boxes,
    note: row.note,
    preparedAt: row.preparedAt,
    preparedBy: row.preparedByName ?? row.preparedByEmail ?? null,
  };
}
