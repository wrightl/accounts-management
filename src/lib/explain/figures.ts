import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies } from "@/db/schema";
import {
  getCollectedPartsInPeriod,
  getQuotePipelinePence,
  getUnbilledOnActiveOrders,
  resolveOverviewPeriod,
} from "@/lib/dashboard/queries";
import { DEFAULT_DATE_FORMAT, formatIsoDate, todayIsoDate, type DateFormat } from "@/lib/dates";
import { buildForecast, type ForecastEventKind } from "@/lib/forecast/engine";
import { getForecastInputs } from "@/lib/forecast/queries";
import { getDashboardKpis } from "@/lib/invoices/queries";
import { getReservesPosition } from "@/lib/ledger/queries";
import { formatGBP } from "@/lib/money";
import { defaultReportPeriod, getExpenseByCategory, getProfitAndLoss } from "@/lib/reports/queries";
import type { Permission } from "@/lib/roles";
import { getSafeToPay } from "@/lib/safe-to-pay/queries";
import { getVatReturnForFiling } from "@/lib/vat-return/filing";
import { listVatReturnPeriods } from "@/lib/vat-return/periods";
import {
  FIGURE_PERMISSIONS,
  type FigureExplanation,
  type FigureId,
  type FigurePart,
} from "@/lib/explain/figure-ids";

export type ExplainContext = {
  /**
   * The dates a figure covers, for figures that have them: the Overview's
   * `?period=` value, a VAT return period's slug, or Reports' dates as
   * `from_to`.
   */
  period?: string | null;
  today?: string;
  dateFormat?: DateFormat;
};

type FigureDefinition = {
  /** Only limited companies have dividends, reserves and corporation tax. */
  ltdOnly?: boolean;
  /** Whether the figure changes with the dates on its screen. */
  usesPeriod?: boolean;
  explain: (companyId: string, ctx: Required<ExplainContext>) => Promise<FigureExplanation>;
};

/** A list filtered to a date range, so people see the records behind a line. */
function between(path: string, from: string, to: string, extra: Record<string, string> = {}) {
  const qs = new URLSearchParams({ ...extra, from, to });
  return `${path}?${qs.toString()}`;
}

/** Keep only lines with an amount, but always at least one. */
function shown(parts: FigurePart[]): FigurePart[] {
  const nonZero = parts.filter((p) => p.pence !== 0);
  return nonZero.length > 0 ? nonZero : parts.slice(0, 1);
}

/** Each kind of forecast item, as the workings name it. */
const FORECAST_LINES: Record<ForecastEventKind, { label: string; href?: string }> = {
  invoice: { label: "Unpaid invoices, on their due dates", href: "/invoices?status=sent" },
  milestone: { label: "Order milestones, once billed and paid", href: "/orders" },
  recurring: { label: "Recurring invoices", href: "/recurring-invoices" },
  vat: { label: "VAT returns", href: "/vat-returns" },
  corporation_tax: { label: "Corporation Tax", href: "/reserves" },
  dividend: { label: "Dividends declared", href: "/dividends" },
  reimbursements: { label: "Owed back to the team for expenses", href: "/reimbursements" },
  hire: { label: "New hire" },
};

/** Reports' dates from `from_to`, or the Reports page's own default. */
async function reportRange(companyId: string, ctx: Required<ExplainContext>) {
  // Reports takes the dates as given, even the wrong way round (it then shows nothing).
  const m = ctx.period ? /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(ctx.period) : null;
  const { from, to } = m ? { from: m[1]!, to: m[2]! } : await defaultReportPeriod(companyId);
  const fmt = (iso: string) => formatIsoDate(iso, ctx.dateFormat);
  return { from, to, label: `${fmt(from)} to ${fmt(to)}` };
}

/** How many expense categories get a line of their own before the rest are grouped. */
const COST_CATEGORY_LINES = 5;

const FIGURES: Record<FigureId, FigureDefinition> = {
  "dashboard.collected": {
    usesPeriod: true,
    async explain(companyId, ctx) {
      const { period } = await resolveOverviewPeriod(companyId, ctx.period);
      const { receivedPence, refundedPence } = await getCollectedPartsInPeriod(
        companyId,
        period.from,
        period.to,
      );
      const valuePence = receivedPence - refundedPence;
      return {
        id: "dashboard.collected",
        title: "Collected",
        valuePence,
        periodLabel: period.label,
        sentence: `Clients paid you ${formatGBP(valuePence)} against invoices in ${period.label}.`,
        why: "This is money that actually arrived, which is what pays your bills. Invoices sent but not paid aren't counted here.",
        parts: shown([
          { label: "Payments received from clients", pence: receivedPence },
          { label: "Refunds paid back to clients", pence: -refundedPence, href: "/credit-notes" },
        ]),
        notes: [
          "Counts each payment on the day it was received, including VAT, and invoices from before you used Alfa.",
        ],
        source: { label: "Invoices", href: "/invoices" },
      };
    },
  },

  "dashboard.outstanding": {
    async explain(companyId) {
      const kpis = await getDashboardKpis(companyId);
      const notDuePence = kpis.outstandingPence - kpis.overduePence;
      return {
        id: "dashboard.outstanding",
        title: "Outstanding",
        term: "outstanding",
        valuePence: kpis.outstandingPence,
        sentence: `Clients owe you ${formatGBP(kpis.outstandingPence)} on invoices you've sent.`,
        why:
          kpis.overduePence > 0
            ? `${formatGBP(kpis.overduePence)} of it is past its due date, so it's worth chasing.`
            : "None of it is overdue yet.",
        parts: shown([
          { label: "Past the due date", pence: kpis.overduePence, href: "/invoices?status=overdue" },
          { label: "Not due yet", pence: notDuePence, href: "/invoices?status=sent" },
        ]),
        notes: [
          "Each invoice counts what's left after payments and credit notes, including VAT.",
        ],
        source: { label: "Invoices", href: "/invoices" },
      };
    },
  },

  "dashboard.profit": {
    usesPeriod: true,
    async explain(companyId, ctx) {
      const { period, settings } = await resolveOverviewPeriod(companyId, ctx.period);
      const pnl = await getProfitAndLoss(companyId, period.from, period.to);
      const invoicedPence = pnl.incomePence + pnl.creditNotePence;
      const costsPence =
        pnl.expensePence - pnl.writeOffPence - pnl.fxDifferencePence + pnl.refundsPence;
      const fx = pnl.fxDifferencePence;
      const notes = [
        "Uses the invoice date, not when you were paid, and leaves VAT out, as your accounts will.",
      ];
      const cutover = settings.invoiceCutoverDate;
      if (cutover !== null && period.from < cutover) {
        notes.push("Leaves out invoices from before you used Alfa.");
      }
      return {
        id: "dashboard.profit",
        title: "Profit",
        term: "netProfit",
        valuePence: pnl.profitPence,
        periodLabel: period.label,
        sentence:
          pnl.profitPence >= 0
            ? `In ${period.label} the business earned ${formatGBP(pnl.profitPence)} more than it spent.`
            : `In ${period.label} the business spent ${formatGBP(-pnl.profitPence)} more than it earned.`,
        why: "Profit is what tax is worked out from, and for a limited company it's what dividends are paid out of.",
        parts: shown([
          {
            label: "Invoiced, before VAT",
            pence: invoicedPence,
            href: between("/invoices", period.from, period.to),
          },
          { label: "Credit notes", pence: -pnl.creditNotePence, href: "/credit-notes" },
          {
            label: "Other money in, such as interest",
            pence: pnl.otherIncomePence,
            href: between("/transactions", period.from, period.to),
          },
          {
            label: "Costs, before VAT",
            pence: -costsPence,
            href: between("/expenses", period.from, period.to),
          },
          {
            label: "Refunds of costs",
            pence: pnl.refundsPence,
            href: between("/transactions", period.from, period.to),
          },
          { label: "Invoices written off", pence: -pnl.writeOffPence },
          fx >= 0
            ? { label: "Lost on exchange rates", pence: -fx }
            : { label: "Gained on exchange rates", pence: -fx },
        ]),
        notes,
        source: { label: "Reports", href: "/reports" },
      };
    },
  },

  "dashboard.pipeline": {
    async explain(companyId) {
      const [quotedPence, unbilledPence] = await Promise.all([
        getQuotePipelinePence(companyId),
        getUnbilledOnActiveOrders(companyId),
      ]);
      const valuePence = quotedPence + unbilledPence;
      return {
        id: "dashboard.pipeline",
        title: "Pipeline",
        term: "pipeline",
        valuePence,
        sentence: `You have ${formatGBP(valuePence)} of work quoted or agreed that isn't invoiced yet.`,
        why: "It's a rough guide to income coming up. Not every quote will be accepted.",
        parts: shown([
          { label: "Open quotes", pence: quotedPence, href: "/quotes" },
          { label: "Still to invoice on orders", pence: unbilledPence, href: "/orders" },
        ]),
        notes: [
          "Amounts include VAT. An accepted quote that became an order is counted once, on the order.",
        ],
        source: { label: "Quotes", href: "/quotes" },
      };
    },
  },

  "safe_to_pay.now": {
    ltdOnly: true,
    async explain(companyId, ctx) {
      const data = await getSafeToPay(companyId, ctx.today, ctx.dateFormat);
      const r = data.result;
      const cashPence = data.cash.known ? data.cash.cashPence : 0;
      const nowPence = Math.max(0, r.freeCashPence);
      const parts: FigurePart[] = [
        { label: "Cash at bank", pence: cashPence, href: "/transactions" },
        ...(data.vatRegistered
          ? [{ label: "VAT owed to HMRC", pence: -r.vatOwedPence, href: "/vat-returns" }]
          : []),
        { label: "Corporation Tax to set aside", pence: -r.corporationTaxPence, href: "/reserves" },
        { label: "Owed back to the team for expenses", pence: -r.billsDuePence, href: "/reimbursements" },
        {
          label: `Buffer of ${data.bufferMonths} month${data.bufferMonths === 1 ? "" : "s"} of spending`,
          pence: -r.bufferPence,
        },
      ];
      if (nowPence !== r.freeCashPence) {
        parts.push({ label: "Can't pay out less than nothing", pence: nowPence - r.freeCashPence });
      }
      if (r.safeNowPence !== nowPence) {
        parts.push({
          label: `Held back: only ${formatGBP(r.reservesPence)} of profit is left to pay out`,
          pence: r.safeNowPence - nowPence,
          href: "/reserves",
        });
      }
      const notes = [
        "An estimate to help you decide, not advice. It doesn't include PAYE or supplier bills not yet in Alfa.",
      ];
      if (!data.cash.known) {
        notes.unshift("Alfa doesn't know your bank balance yet, so cash counts as nothing.");
      }
      return {
        id: "safe_to_pay.now",
        title: "Safe to pay yourself",
        valuePence: r.safeNowPence,
        sentence: `The company could pay out ${formatGBP(r.safeNowPence)} in dividends today and still cover what it owes.`,
        why:
          r.limitedBy === "reserves"
            ? "It's limited by profit: a company can only pay dividends from profit it has kept."
            : "It's limited by cash: it keeps back what the company owes and a buffer for running costs.",
        parts,
        notes,
        source: { label: "Safe to pay yourself", href: "/safe-to-pay" },
      };
    },
  },

  "safe_to_pay.vat_owed": {
    ltdOnly: true,
    async explain(companyId, ctx) {
      const data = await getSafeToPay(companyId, ctx.today, ctx.dateFormat);
      const parts: FigurePart[] = data.vatParts.map((p) => ({
        label: p.label,
        pence: p.pence,
        href: "/vat-returns",
        note: p.source === "hmrc" ? "HMRC's own figure" : undefined,
      }));
      const total = parts.reduce((t, p) => t + p.pence, 0);
      const valuePence = data.result.vatOwedPence;
      if (valuePence !== total) {
        parts.push({ label: "VAT HMRC owes you back isn't counted", pence: valuePence - total });
      }
      return {
        id: "safe_to_pay.vat_owed",
        title: "VAT owed",
        term: "vat",
        valuePence,
        sentence: data.vatRegistered
          ? `You've collected ${formatGBP(valuePence)} more VAT than you've paid, and it's due to HMRC.`
          : "The company isn't registered for VAT, so it owes none.",
        why: "VAT you charge clients belongs to HMRC, so it's kept back before working out what you can pay yourself.",
        parts: shown(parts),
        notes: [
          "Worked out to date: VAT on invoices less VAT on costs, for this quarter and any return not yet paid.",
        ],
        source: { label: "VAT returns", href: "/vat-returns" },
      };
    },
  },

  "safe_to_pay.corporation_tax": {
    ltdOnly: true,
    async explain(companyId, ctx) {
      const data = await getSafeToPay(companyId, ctx.today, ctx.dateFormat);
      const valuePence = data.result.corporationTaxPence;
      return {
        id: "safe_to_pay.corporation_tax",
        title: "Corporation Tax",
        term: "corporationTax",
        valuePence,
        sentence: `About ${formatGBP(valuePence)} of the company's profit will go on Corporation Tax.`,
        why: "It's paid after the year ends, so setting it aside now stops the bill coming as a surprise.",
        parts: shown(
          data.taxParts.map((p) => ({ label: p.label, pence: p.pence, href: "/reserves" })),
        ),
        notes: [
          "An estimate from profit in Alfa. Your accountant may adjust it, for example for equipment you've bought.",
        ],
        source: { label: "Tax & reserves", href: "/reserves" },
      };
    },
  },

  "reserves.available": {
    ltdOnly: true,
    async explain(companyId, ctx) {
      const reserves = await getReservesPosition(companyId, ctx.today);
      const year = reserves.currentYear;
      const fmt = (iso: string) => formatIsoDate(iso, ctx.dateFormat);
      const parts: FigurePart[] = [
        { label: "Kept from earlier years", pence: year.openingReservesPence },
        { label: "Profit this year so far", pence: year.profitPence, href: "/reports" },
        { label: "Corporation Tax on it", pence: -year.tax.taxPence },
        { label: "Dividends declared this year", pence: -year.dividendsPence, href: "/dividends" },
      ];
      if (reserves.availablePence !== year.closingReservesPence) {
        parts.push({
          label: "Can't pay out less than nothing",
          pence: reserves.availablePence - year.closingReservesPence,
        });
      }
      const notes = [
        "An estimate on accounting profit. Your accountant adjusts it for things like equipment and costs HMRC doesn't allow.",
      ];
      if (!reserves.hasOpeningBalances) {
        notes.push("If the company traded before you used Alfa, add opening balances so earlier profit counts.");
      }
      return {
        id: "reserves.available",
        title: "Profits available to distribute",
        term: "retainedEarnings",
        valuePence: reserves.availablePence,
        periodLabel: `Financial year ${fmt(year.start)} to ${fmt(year.end)}, to ${fmt(reserves.asOf)}`,
        sentence: `The company has ${formatGBP(reserves.availablePence)} of profit after tax that it could pay out as dividends.`,
        why: "A limited company can only pay dividends from profit it has kept. Paying more can be unlawful.",
        parts: shown(parts),
        notes,
        source: { label: "Tax & reserves", href: "/reserves" },
      };
    },
  },
  "forecast.low_point": {
    async explain(companyId, ctx) {
      const inputs = await getForecastInputs(companyId, ctx.today);
      // The forecast page with no what-ifs, which is where the button shows.
      const forecast = buildForecast({
        openingCashPence: inputs.cash.known ? inputs.cash.cashPence : 0,
        firstWeekStart: inputs.firstWeekStart,
        events: inputs.events,
        weeklySpendPence: inputs.weeklySpendPence,
        lowCashPence: 0,
      });
      const low = forecast.lowest;
      const weeks = forecast.weeks.slice(0, low.index + 1);
      const byKind = new Map<ForecastEventKind, number>();
      for (const e of weeks.flatMap((w) => w.events)) {
        byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + e.amountPence);
      }
      const weekCount = weeks.length;
      const fmt = (iso: string) => formatIsoDate(iso, ctx.dateFormat);
      const parts: FigurePart[] = [
        { label: "Cash now", pence: forecast.openingCashPence, href: "/transactions" },
        ...(Object.keys(FORECAST_LINES) as ForecastEventKind[]).map((kind) => ({
          ...FORECAST_LINES[kind],
          pence: byKind.get(kind) ?? 0,
        })),
        {
          label: `Regular spending: ${weekCount} week${weekCount === 1 ? "" : "s"} at ${formatGBP(inputs.weeklySpendPence)}`,
          pence: -inputs.weeklySpendPence * weekCount,
          href: "/expenses",
        },
      ];
      const notes = [
        "Leaves out payroll, PAYE and supplier bills not yet in Alfa, and any what-ifs you've set on the page.",
      ];
      if (!inputs.cash.known) {
        notes.unshift("Alfa doesn't know your bank balance yet, so the forecast starts from nothing.");
      }
      return {
        id: "forecast.low_point",
        title: "Lowest point",
        valuePence: low.closingPence,
        periodLabel: `Week of ${fmt(low.start)}`,
        sentence:
          low.closingPence >= 0
            ? `Cash is forecast to be at its lowest in the week of ${fmt(low.start)}, at ${formatGBP(low.closingPence)}.`
            : `Cash is forecast to run out, reaching ${formatGBP(low.closingPence)} in the week of ${fmt(low.start)}.`,
        why: "It's the tightest moment in the next 13 weeks, so it's what to plan for before taking on a cost or paying yourself.",
        // Keep "Cash now" first even when it's nothing, as the other lines add to it.
        parts: [parts[0]!, ...parts.slice(1).filter((p) => p.pence !== 0)],
        notes,
        source: { label: "Cash forecast", href: "/forecast" },
      };
    },
  },

  "vat.due": {
    usesPeriod: true,
    async explain(companyId, ctx) {
      const { periods } = await listVatReturnPeriods(companyId, ctx.today);
      const period = ctx.period
        ? periods.find((p) => p.slug === ctx.period)
        : // As the VAT returns page: the next return to file, else the one in progress.
          (periods.filter((p) => p.status === "open").at(-1) ??
          periods.find((p) => p.status === "in_progress"));
      if (!period) {
        throw new FigureNotAvailableError(
          ctx.period ? "There's no VAT return for those dates." : "There's no VAT return to explain yet.",
        );
      }
      const result = await getVatReturnForFiling(companyId, period);
      if (!result.ok) {
        throw new FigureNotAvailableError(
          result.reason === "not_vat_registered"
            ? "The company isn't registered for VAT."
            : "Alfa works out VAT returns for standard accounting only.",
        );
      }
      const before = result.uncorrectedBoxes;
      const selfAccounted = result.contributions.reduce((t, c) => t + c.selfAccountedVatPence, 0);
      const fmt = (iso: string) => formatIsoDate(iso, ctx.dateFormat);
      const href = `/vat-returns/${period.slug}`;
      const valuePence = result.netVatPence;
      const notes = [
        "Sales count by invoice and credit note date, and costs by the date they were spent.",
      ];
      if (selfAccounted !== 0) {
        notes.push(
          `Both lines include ${formatGBP(selfAccounted)} of VAT you account for yourself on reverse charge or import costs, so it makes no difference to what's due.`,
        );
      }
      if (period.status === "filed") {
        notes.push("This return is filed: HMRC's record is the one that counts, and the return shows any difference.");
      }
      return {
        id: "vat.due",
        title: "VAT to pay",
        term: "vat",
        valuePence,
        periodLabel: `${fmt(period.periodStart)} to ${fmt(period.periodEnd)}`,
        sentence:
          valuePence >= 0
            ? `For this quarter you owe HMRC ${formatGBP(valuePence)}: the VAT you charged less the VAT you paid.`
            : `For this quarter HMRC owes you ${formatGBP(-valuePence)}, as you paid more VAT than you charged.`,
        why: "VAT you charge clients isn't the business's money. It's paid to HMRC with the return, so it's worth keeping aside.",
        parts: shown([
          { label: "VAT on sales (Box 1)", pence: before.vatDueSales, href },
          { label: "VAT on goods from the EU (Box 2)", pence: before.vatDueAcquisitions, href },
          { label: "Corrections to earlier returns", pence: result.correctionPence, href },
          { label: "VAT on costs you can claim back (Box 4)", pence: -before.vatReclaimedCurrPeriod, href },
        ]),
        notes,
        source: { label: "VAT return", href },
      };
    },
  },

  "reports.income": {
    usesPeriod: true,
    async explain(companyId, ctx) {
      const range = await reportRange(companyId, ctx);
      const pnl = await getProfitAndLoss(companyId, range.from, range.to);
      return {
        id: "reports.income",
        title: "Income",
        valuePence: pnl.incomePence,
        periodLabel: range.label,
        sentence: `You invoiced ${formatGBP(pnl.incomePence)} of work from ${range.label}, before VAT.`,
        why: "It's the income in your accounts, counted when you invoice rather than when you're paid.",
        parts: shown([
          {
            label: "Invoiced, before VAT",
            pence: pnl.incomePence + pnl.creditNotePence,
            href: between("/invoices", range.from, range.to),
          },
          { label: "Credit notes", pence: -pnl.creditNotePence, href: "/credit-notes" },
        ]),
        notes: [
          "Uses the invoice date and leaves out drafts and void invoices. Other money in, such as interest, is shown on its own line on Reports.",
        ],
        source: { label: "Reports", href: between("/reports", range.from, range.to) },
      };
    },
  },

  "reports.costs": {
    usesPeriod: true,
    async explain(companyId, ctx) {
      const range = await reportRange(companyId, ctx);
      const [pnl, categories] = await Promise.all([
        getProfitAndLoss(companyId, range.from, range.to),
        getExpenseByCategory(companyId, range.from, range.to),
      ]);
      const own = categories.slice(0, COST_CATEGORY_LINES);
      const rest = categories.slice(COST_CATEGORY_LINES);
      const parts: FigurePart[] = own.map((c) => ({
        label: c.category,
        pence: c.totalPence,
        href:
          c.category === "Uncategorised"
            ? between("/expenses", range.from, range.to)
            : between("/expenses", range.from, range.to, { category: c.category }),
      }));
      if (rest.length > 0) {
        parts.push({
          label: `${rest.length} other categor${rest.length === 1 ? "y" : "ies"}`,
          pence: rest.reduce((t, c) => t + c.totalPence, 0),
          href: between("/expenses", range.from, range.to),
        });
      }
      parts.push({
        label: "Less refunds of costs",
        pence: -pnl.refundsPence,
        href: between("/transactions", range.from, range.to),
      });
      parts.push({ label: "Invoices written off", pence: pnl.writeOffPence, href: "/invoices" });
      const fx = pnl.fxDifferencePence;
      parts.push(
        fx >= 0
          ? { label: "Lost on exchange rates", pence: fx }
          : { label: "Gained on exchange rates", pence: fx },
      );
      return {
        id: "reports.costs",
        title: "Expenses",
        valuePence: pnl.expensePence,
        periodLabel: range.label,
        sentence: `The business spent ${formatGBP(pnl.expensePence)} from ${range.label}, before VAT.`,
        why: "Costs come off income to give profit, so every one you record lowers the tax you pay.",
        parts: shown(parts),
        notes: [
          "Counts each expense on the date it was spent, including ones a founder paid and was paid back for. Expenses waiting for review, and claims marked as not allowed, aren't counted.",
        ],
        source: { label: "Reports", href: between("/reports", range.from, range.to) },
      };
    },
  },
};

export class FigureNotAvailableError extends Error {}

/** Who may see a figure, so callers can check before asking for it. */
export function figurePermission(id: FigureId): Permission {
  return FIGURE_PERMISSIONS[id];
}

/**
 * Explain one figure for one company. Every query behind it is the one that
 * works out the figure on screen, so the explanation can't disagree with it.
 * Throws FigureNotAvailableError for a figure the company doesn't have, such
 * as dividends for a sole trader.
 */
export async function explainFigure(
  companyId: string,
  id: FigureId,
  ctx: ExplainContext = {},
): Promise<FigureExplanation> {
  const figure = FIGURES[id];
  if (figure.ltdOnly) {
    const [company] = await getDb()
      .select({ entityType: companies.entityType })
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1);
    if (company?.entityType !== "limited_company") {
      throw new FigureNotAvailableError("That figure is only for limited companies.");
    }
  }
  return figure.explain(companyId, {
    period: figure.usesPeriod ? (ctx.period ?? null) : null,
    today: ctx.today ?? todayIsoDate(),
    dateFormat: ctx.dateFormat ?? DEFAULT_DATE_FORMAT,
  });
}
