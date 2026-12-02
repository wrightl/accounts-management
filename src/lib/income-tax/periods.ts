import "server-only";
import { todayIsoDate } from "@/lib/dates";
import { getStoredItsa } from "@/lib/hmrc/itsa";
import { checkMtdForIncomeTax, quarterlyPeriods, taxYearLabel, taxYearOf, taxYearStartYear } from "@/lib/income-tax/mtd";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";

/**
 * The quarterly update periods to show (roadmap item 19, PR 2): HMRC's own
 * once Alfa has synced them, otherwise the standard quarters from the tax year
 * Making Tax Digital starts, or this tax year as a preview when that isn't
 * known yet. Updates are cumulative, so each period runs from the start of the
 * tax year.
 */

export type ItsaPeriodStatus = "filed" | "open" | "in_progress";

export interface ItsaPeriod {
  /** The period end, which identifies it in the URL. */
  slug: string;
  taxYear: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: ItsaPeriodStatus;
  receivedOn: string | null;
  source: "hmrc" | "calculated";
}

function statusOf(periodEnd: string, fulfilled: boolean, today: string): ItsaPeriodStatus {
  if (fulfilled) return "filed";
  return periodEnd < today ? "open" : "in_progress";
}

export async function listItsaPeriods(
  companyId: string,
  today: string = todayIsoDate(),
): Promise<{ periods: ItsaPeriod[]; source: "hmrc" | "calculated"; mtdFrom: string | null }> {
  const [settings, stored] = await Promise.all([getIncomeTaxSettings(companyId), getStoredItsa(companyId)]);
  const check = checkMtdForIncomeTax(settings.itsaQualifyingIncome);
  const mtdFrom = check.status === "required" ? check.startsOn : null;

  const quarterly = stored?.obligations.filter((o) => o.kind === "quarterly") ?? [];
  if (stored && quarterly.length) {
    const periods = quarterly
      .map((o) => ({
        slug: o.periodEnd,
        taxYear: taxYearOf(o.periodEnd),
        periodStart: o.periodStart,
        periodEnd: o.periodEnd,
        dueDate: o.dueDate,
        status: statusOf(o.periodEnd, o.status === "fulfilled", today),
        receivedOn: o.receivedOn,
        source: "hmrc" as const,
      }))
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
    return { periods, source: "hmrc", mtdFrom };
  }

  const current = taxYearStartYear(taxYearOf(today));
  const first = mtdFrom ? Math.min(taxYearStartYear(taxYearOf(mtdFrom)), current) : current;
  const periods: ItsaPeriod[] = [];
  for (let y = first; y <= current; y++) {
    for (const q of quarterlyPeriods(taxYearLabel(y))) {
      // Only quarters that have started.
      if (y === current && q.quarter > 1 && quarterlyPeriods(taxYearLabel(y))[q.quarter - 2]!.periodEnd >= today) continue;
      periods.push({
        slug: q.periodEnd,
        taxYear: q.taxYear,
        periodStart: q.periodStart,
        periodEnd: q.periodEnd,
        dueDate: q.dueDate,
        status: statusOf(q.periodEnd, false, today),
        receivedOn: null,
        source: "calculated",
      });
    }
  }
  return { periods: periods.reverse(), source: "calculated", mtdFrom };
}

export async function getItsaPeriod(
  companyId: string,
  slug: string,
  today: string = todayIsoDate(),
): Promise<ItsaPeriod | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slug)) return null;
  const { periods } = await listItsaPeriods(companyId, today);
  return periods.find((p) => p.slug === slug) ?? null;
}
