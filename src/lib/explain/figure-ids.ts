import type { PlainWordId } from "@/lib/plain-words";

/**
 * Figures people can ask "where did this come from?" about. Kept apart from
 * the registry so client components can name a figure without loading the
 * queries behind it.
 */
export const FIGURE_IDS = [
  "dashboard.collected",
  "dashboard.outstanding",
  "dashboard.profit",
  "dashboard.pipeline",
  "safe_to_pay.now",
  "safe_to_pay.vat_owed",
  "safe_to_pay.corporation_tax",
  "reserves.available",
] as const;

export type FigureId = (typeof FIGURE_IDS)[number];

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
