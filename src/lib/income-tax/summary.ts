import {
  HMRC_EXPENSE_LINES,
  HMRC_LINE_LABEL,
  resolveMapping,
  UNCATEGORISED,
  WRITE_OFF_LINE,
  type CategoryMapping,
  type HmrcExpenseLine,
} from "@/lib/income-tax/categories";

/**
 * The cumulative period summary for a quarterly update (roadmap item 19,
 * PR 2): turnover, other income and HMRC's expense lines for the tax year so
 * far, worked out from the records the year-end pack already counts on the
 * business's accounting basis. No queries; see period-summary.ts for loading.
 */

export type TurnoverSource = "invoice" | "credit_note" | "cash_receipt";

export interface SummaryInput {
  basis: "cash" | "accruals";
  fixedAssetThresholdPence: number;
  /** Signed: credit notes and refunds are negative. Net of VAT. */
  turnover: Array<{ kind: TurnoverSource; id: string; ref: string; date: string; label: string; pence: number }>;
  otherIncome: Array<{ id: string; date: string; label: string; category: string; pence: number }>;
  /** Refunds of costs received in the period, positive, each under the expense category it reduces. */
  refunds?: Array<{ id: string; date: string; label: string; category: string; pence: number }>;
  /** Expenses counted in the period on the basis, net of VAT where it is reclaimed. */
  expenses: Array<{ id: string; ref: string; date: string | null; label: string; category: string | null; pence: number }>;
  /** Accruals only: amounts written off invoices. FX is signed (a gain is negative). */
  writeOffs: Array<{ id: string; kind: keyof typeof WRITE_OFF_LINE; date: string; label: string; pence: number }>;
  /** The business's own mappings, by Alfa category. */
  mappings: ReadonlyMap<string, CategoryMapping>;
}

export type SummarySection = "turnover" | "other" | HmrcExpenseLine;

export interface Contribution {
  section: SummarySection;
  kind: TurnoverSource | "other_income" | "expense" | "refund" | "write_off";
  id: string;
  ref: string;
  date: string | null;
  label: string;
  /** The Alfa category it came from, for expenses and other income. */
  category: string | null;
  pence: number;
  /** Counted in the line's disallowable figure as well. */
  disallowable: boolean;
  /** Why it is disallowable, when Alfa decided rather than the business. */
  reason: string | null;
}

export interface SummaryLine {
  line: HmrcExpenseLine;
  label: string;
  expensePence: number;
  disallowablePence: number;
}

export interface CategoryCheck {
  category: string;
  pence: number;
  line: HmrcExpenseLine;
  message: string;
}

export interface PeriodSummary {
  turnoverPence: number;
  otherIncomePence: number;
  /** Every HMRC line, zero ones included, in HMRC's order. */
  lines: SummaryLine[];
  totalExpensesPence: number;
  totalDisallowablePence: number;
  /** Income less expenses, with the disallowable part added back: the taxable profit so far. */
  profitPence: number;
  contributions: Contribution[];
  /** Categories with costs in the period whose mapping should be checked. */
  checks: CategoryCheck[];
  uncategorisedCount: number;
}

const CAPITAL_REASON =
  "Over your fixed asset threshold on traditional accounting: a capital cost, claimed through capital allowances at the year end.";

export function buildPeriodSummary(input: SummaryInput): PeriodSummary {
  const contributions: Contribution[] = [];

  for (const t of input.turnover) {
    contributions.push({
      section: "turnover",
      kind: t.kind,
      id: t.id,
      ref: t.ref,
      date: t.date,
      label: t.label,
      category: null,
      pence: t.pence,
      disallowable: false,
      reason: null,
    });
  }
  for (const o of input.otherIncome) {
    contributions.push({
      section: "other",
      kind: "other_income",
      id: o.id,
      ref: "",
      date: o.date,
      label: o.label,
      category: o.category,
      pence: o.pence,
      disallowable: false,
      reason: null,
    });
  }

  const usedCategories = new Map<string, number>();
  let uncategorisedCount = 0;
  for (const e of input.expenses) {
    const category = e.category ?? UNCATEGORISED;
    if (!e.category) uncategorisedCount++;
    usedCategories.set(category, (usedCategories.get(category) ?? 0) + e.pence);
    const mapping = resolveMapping(category, input.mappings);
    const capital =
      input.basis === "accruals" && e.category === "Equipment" && e.pence > input.fixedAssetThresholdPence;
    contributions.push({
      section: capital ? "depreciation" : mapping.line,
      kind: "expense",
      id: e.id,
      ref: e.ref,
      date: e.date,
      label: e.label,
      category,
      pence: e.pence,
      disallowable: capital || mapping.disallowable,
      reason: capital ? CAPITAL_REASON : null,
    });
  }
  for (const r of input.refunds ?? []) {
    usedCategories.set(r.category, (usedCategories.get(r.category) ?? 0) - r.pence);
    const mapping = resolveMapping(r.category, input.mappings);
    contributions.push({
      section: mapping.line,
      kind: "refund",
      id: r.id,
      ref: "",
      date: r.date,
      label: `Refund: ${r.label}`,
      category: r.category,
      pence: -r.pence,
      disallowable: mapping.disallowable,
      reason: null,
    });
  }
  for (const w of input.writeOffs) {
    contributions.push({
      section: WRITE_OFF_LINE[w.kind],
      kind: "write_off",
      id: w.id,
      ref: "",
      date: w.date,
      label: w.label,
      category: null,
      pence: w.pence,
      disallowable: false,
      reason: null,
    });
  }

  const sumWhere = (keep: (c: Contribution) => boolean) =>
    contributions.filter(keep).reduce((t, c) => t + c.pence, 0);
  const lines: SummaryLine[] = HMRC_EXPENSE_LINES.map((line) => ({
    line,
    label: HMRC_LINE_LABEL[line],
    expensePence: sumWhere((c) => c.section === line),
    disallowablePence: sumWhere((c) => c.section === line && c.disallowable),
  }));
  const turnoverPence = sumWhere((c) => c.section === "turnover");
  const otherIncomePence = sumWhere((c) => c.section === "other");
  const totalExpensesPence = lines.reduce((t, l) => t + l.expensePence, 0);
  const totalDisallowablePence = lines.reduce((t, l) => t + l.disallowablePence, 0);

  const checks: CategoryCheck[] = [...usedCategories]
    .map(([category, pence]) => ({ category, pence, mapping: resolveMapping(category, input.mappings) }))
    .filter((c) => !c.mapping.confirmed && c.mapping.check)
    .map((c) => ({ category: c.category, pence: c.pence, line: c.mapping.line, message: c.mapping.check! }))
    .sort((a, b) => a.category.localeCompare(b.category));

  return {
    turnoverPence,
    otherIncomePence,
    lines,
    totalExpensesPence,
    totalDisallowablePence,
    profitPence: turnoverPence + otherIncomePence - totalExpensesPence + totalDisallowablePence,
    contributions,
    checks,
    uncategorisedCount,
  };
}

/** Why this summary can't be sent as it stands, or an empty list. */
export function summaryBlockers(summary: PeriodSummary): string[] {
  const out: string[] = [];
  if (summary.turnoverPence < 0) {
    out.push("Turnover for the year so far is below zero: credit notes and refunds are more than sales. HMRC won't accept that.");
  }
  if (summary.otherIncomePence < 0) out.push("Other income for the year so far is below zero. HMRC won't accept that.");
  return out;
}

const pounds = (pence: number) => Math.round(pence) / 100;

/**
 * The body for HMRC's create or amend cumulative period summary. Each update
 * replaces the last for the tax year, so lines with nothing in them are left
 * out rather than sent as zero.
 */
export function toHmrcCumulativeBody(summary: PeriodSummary, period: { periodStart: string; periodEnd: string }) {
  const expenses: Record<string, number> = {};
  const disallowable: Record<string, number> = {};
  for (const l of summary.lines) {
    if (l.expensePence !== 0) expenses[l.line] = pounds(l.expensePence);
    if (l.disallowablePence !== 0) disallowable[`${l.line}Disallowable`] = pounds(l.disallowablePence);
  }
  return {
    periodDates: { periodStartDate: period.periodStart, periodEndDate: period.periodEnd },
    periodIncome: {
      ...(summary.turnoverPence !== 0 ? { turnover: pounds(summary.turnoverPence) } : {}),
      ...(summary.otherIncomePence !== 0 ? { other: pounds(summary.otherIncomePence) } : {}),
    },
    ...(Object.keys(expenses).length ? { periodExpenses: expenses } : {}),
    ...(Object.keys(disallowable).length ? { periodDisallowableExpenses: disallowable } : {}),
  };
}
