import type { PlainWordId } from "@/lib/plain-words";
import type { Permission } from "@/lib/roles";

/**
 * Figures people can ask "where did this come from?" about. Kept apart from
 * the registry so client components can name a figure without loading the
 * queries behind it.
 */
/** The Overview's headline tiles. */
export const OVERVIEW_FIGURE_IDS = [
  "dashboard.collected",
  "dashboard.outstanding",
  "dashboard.profit",
  "dashboard.pipeline",
] as const;

/** Safe to pay yourself and the tax and profit behind it: limited companies only. */
export const SAFE_TO_PAY_FIGURE_IDS = [
  "safe_to_pay.now",
  "safe_to_pay.vat_owed",
  "safe_to_pay.corporation_tax",
  "reserves.available",
] as const;

/** The cash forecast, on its own page. */
export const FORECAST_FIGURE_IDS = ["forecast.low_point"] as const;

/** Reports and VAT returns, which accountants can open as well. */
export const FILING_FIGURE_IDS = ["vat.due", "reports.income", "reports.costs"] as const;

export const FIGURE_IDS = [
  ...OVERVIEW_FIGURE_IDS,
  ...SAFE_TO_PAY_FIGURE_IDS,
  ...FORECAST_FIGURE_IDS,
  ...FILING_FIGURE_IDS,
] as const;

export type FigureId = (typeof FIGURE_IDS)[number];

/**
 * The permission of the screen that shows each figure. Every way in to an
 * explanation (the panel, the assistant) checks it.
 */
export const FIGURE_PERMISSIONS: Record<FigureId, Permission> = {
  "dashboard.collected": "accounts:read",
  "dashboard.outstanding": "accounts:read",
  "dashboard.profit": "accounts:read",
  "dashboard.pipeline": "accounts:read",
  "safe_to_pay.now": "reports:read",
  "safe_to_pay.vat_owed": "reports:read",
  "safe_to_pay.corporation_tax": "reports:read",
  // Explained where Safe to pay shows it, so it takes that page's permission.
  "reserves.available": "reports:read",
  "forecast.low_point": "reports:read",
  "vat.due": "filing:read",
  "reports.income": "filing:read",
  "reports.costs": "filing:read",
};

/** A date range as one value, `2026-04-01_2027-03-31`, as VAT return periods are written. */
export function rangeKey(from: string, to: string): string {
  return `${from}_${to}`;
}

export function isFigureId(value: unknown): value is FigureId {
  return typeof value === "string" && (FIGURE_IDS as readonly string[]).includes(value);
}

/** One line of the workings. Amounts taken away are negative. */
export type FigurePart = {
  label: string;
  pence: number;
  /** A list showing the records behind this line. */
  href?: string;
  note?: string;
};

/**
 * A figure, explained in three layers: one sentence, the workings, and links
 * to the records. The parts always add up to `valuePence`.
 */
export type FigureExplanation = {
  id: FigureId;
  title: string;
  /** The accounting term the title stands for, for the everyday-words setting. */
  term?: PlainWordId;
  valuePence: number;
  /** The dates the figure covers, when it isn't simply "today". */
  periodLabel?: string;
  /** What the figure is, in one plain sentence that includes the amount. */
  sentence: string;
  /** Why it matters to the business. */
  why: string;
  parts: FigurePart[];
  /** Anything the workings leave out, or assume. */
  notes: string[];
  /** The screen with the full detail. */
  source: { label: string; href: string };
};
