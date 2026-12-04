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
import { getDashboardKpis } from "@/lib/invoices/queries";
import { getReservesPosition } from "@/lib/ledger/queries";
import { formatGBP } from "@/lib/money";
import { getProfitAndLoss } from "@/lib/reports/queries";
import type { Permission } from "@/lib/roles";
import { getSafeToPay } from "@/lib/safe-to-pay/queries";
import type { FigureExplanation, FigureId, FigurePart } from "@/lib/explain/figure-ids";

export type ExplainContext = {
  /** The Overview's `?period=` value, for figures that cover a period. */
  period?: string | null;
  today?: string;
  dateFormat?: DateFormat;
};

type FigureDefinition = {
  /** The permission that opens the screen showing this figure. */
  permission: Permission;
  /** Only limited companies have dividends, reserves and corporation tax. */
  ltdOnly?: boolean;
  /** Whether the figure changes with the Overview's period. */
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

const FIGURES: Record<FigureId, FigureDefinition> = {
  "dashboard.collected": {
    permission: "accounts:read",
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
    permission: "accounts:read",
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
    permission: "accounts:read",
    usesPeriod: true,
    async explain(companyId, ctx) {
      const { period, settings } = await resolveOverviewPeriod(companyId, ctx.period);
      const pnl = await getProfitAndLoss(companyId, period.from, period.to);
      const invoicedPence = pnl.incomePence + pnl.creditNotePence;
      const costsPence = pnl.expensePence - pnl.writeOffPence - pnl.fxDifferencePence;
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
    permission: "accounts:read",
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
    permission: "reports:read",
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
    permission: "reports:read",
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
    permission: "reports:read",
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
    permission: "filing:read",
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
};

export class FigureNotAvailableError extends Error {}

/** Who may see a figure, so callers can check before asking for it. */
export function figurePermission(id: FigureId): Permission {
  return FIGURES[id].permission;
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
