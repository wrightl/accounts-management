import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, deadlineFilings, users } from "@/db/schema";
import { todayIsoDate } from "@/lib/dates";
import { getStoredItsa } from "@/lib/hmrc/itsa";
import { getStoredVatObligations } from "@/lib/hmrc/vat-obligations";
import { checkMtdForIncomeTax } from "@/lib/income-tax/mtd";
import { addDays } from "@/lib/ledger/corporation-tax";
import {
  deadlineKey,
  deadlineStatus,
  listDeadlines,
  type Deadline,
  type DeadlineStatus,
} from "@/lib/deadlines/calc";

/** How far back unfinished deadlines stay on the list. */
export const LOOKBACK_DAYS = 90;
/** How far ahead the calendar looks. */
export const HORIZON_DAYS = 365;

export type DeadlineRow = Deadline & {
  status: DeadlineStatus;
  /** Days until due; negative when overdue. */
  daysLeft: number;
  filedOn: string | null;
  filedByName: string | null;
  /** Filed according to HMRC, so it can't be marked not done in Alfa. */
  filedWithHmrc: boolean;
};

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export async function getDeadlineSettings(companyId: string) {
  const [row] = await getDb()
    .select({
      entityType: companies.entityType,
      companyNumber: companies.companyNumber,
      financialYearEndMonth: companies.financialYearEndMonth,
      vatRegistered: companies.vatRegistered,
      vatQuarterEndMonth: companies.vatQuarterEndMonth,
      incorporatedOn: companies.incorporatedOn,
      accountsDue: companies.accountsDue,
      confirmationStatementDue: companies.confirmationStatementDue,
      companiesHouseSyncedAt: companies.companiesHouseSyncedAt,
      createdAt: companies.createdAt,
      itsaQualifyingIncome: companies.itsaQualifyingIncome,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!row) throw new Error("Company not found");
  const check = row.entityType === "sole_trader" ? checkMtdForIncomeTax(row.itsaQualifyingIncome) : null;
  return { ...row, mtdIncomeTaxFrom: check?.status === "required" ? check.startsOn : null };
}

/**
 * Deadlines from {@link LOOKBACK_DAYS} ago to {@link HORIZON_DAYS} ahead, with
 * whether each has been marked done. Worked-out deadlines from before the
 * company joined Alfa are left out; Companies House's own dates always show.
 */
export async function getDeadlines(
  companyId: string,
  today: string = todayIsoDate(),
  horizonDays: number = HORIZON_DAYS,
) {
  const db = getDb();
  const settings = await getDeadlineSettings(companyId);
  const joined = todayIsoDate(settings.createdAt);
  const from = addDays(today, -LOOKBACK_DAYS);
  const to = addDays(today, horizonDays);

  const filings = await db
    .select({
      kind: deadlineFilings.kind,
      dueDate: deadlineFilings.dueDate,
      filedOn: deadlineFilings.filedOn,
      filedByName: users.name,
      filedByEmail: users.email,
    })
    .from(deadlineFilings)
    .leftJoin(users, eq(users.id, deadlineFilings.filedByUserId))
    .where(eq(deadlineFilings.companyId, companyId));
  const filed = new Map(filings.map((f) => [deadlineKey(f), f]));
  const [hmrc, itsa] = await Promise.all([
    settings.vatRegistered ? getStoredVatObligations(companyId) : null,
    settings.entityType === "sole_trader" ? getStoredItsa(companyId) : null,
  ]);

  const deadlines: DeadlineRow[] = listDeadlines(settings, from, to, hmrc?.obligations ?? null, itsa?.obligations ?? null)
    .filter((d) => d.source !== "calculated" || d.dueDate >= joined)
    .map((d) => {
      const filing = filed.get(deadlineKey(d));
      const filedWithHmrc = Boolean(d.hmrcReceivedOn);
      return {
        ...d,
        status: deadlineStatus(d.dueDate, today, Boolean(filing) || filedWithHmrc),
        daysLeft: daysBetween(today, d.dueDate),
        filedOn: d.hmrcReceivedOn ?? filing?.filedOn ?? null,
        filedByName: filedWithHmrc
          ? null
          : filing
            ? (filing.filedByName ?? filing.filedByEmail ?? null)
            : null,
        filedWithHmrc,
      };
    })
    // Done ones stay only while they're still in the future or recent.
    .filter((d) => d.status !== "done" || d.dueDate >= addDays(today, -30));

  const isLtd = settings.entityType === "limited_company";
  return {
    today,
    settings,
    deadlines,
    /** When VAT periods last came from HMRC; null when they're worked out here. */
    vatObligationsSyncedAt: hmrc?.syncedAt ?? null,
    /** When Income Tax dates last came from HMRC; null when they're worked out here. */
    itsaSyncedAt: itsa?.syncedAt ?? null,
    /** Ltd without any Companies House dates: the confirmation statement can't be shown. */
    missingCompaniesHouse:
      isLtd && !settings.incorporatedOn && !settings.confirmationStatementDue,
  };
}

/** Open deadlines due within `days` (including overdue ones), soonest first. */
export async function getUpcomingDeadlines(
  companyId: string,
  days: number,
  today: string = todayIsoDate(),
): Promise<DeadlineRow[]> {
  const { deadlines } = await getDeadlines(companyId, today, days);
  return deadlines.filter((d) => d.status !== "done");
}
