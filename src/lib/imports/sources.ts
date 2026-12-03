import { normaliseHeader } from "@/lib/csv/headers";
import type { TaxCode } from "@/lib/tax-codes";

/**
 * Exports from other accounting software, recognised so people can import
 * them as they come rather than reshaping them first.
 *
 * Built from the documented Xero import/export templates and QuickBooks
 * Online's standard reports, not from files captured from each product, so
 * the aliases are lenient and a file that isn't recognised falls back to
 * the column mapper. Kept apart from the bank presets, whose ids are bank
 * slugs stored on the company.
 */

export type ImportSource = "xero" | "quickbooks";
export type ImportKind = "invoices" | "clients";

export const IMPORT_SOURCE_LABELS: Record<ImportSource, string> = {
  xero: "Xero",
  quickbooks: "QuickBooks",
};

interface SourcePreset {
  /** Each group needs at least one of its headers, normalised, for a match. */
  fingerprint: Record<ImportKind, string[][]>;
}

const PRESETS: Record<ImportSource, SourcePreset> = {
  xero: {
    fingerprint: {
      // "Tax type", "InvoiceAmountDue" and the PO/SA address columns are Xero's own words.
      invoices: [["contact name"], ["invoice number"], ["tax type", "invoice amount due", "po address line 1"]],
      clients: [["contact name"], ["po address line 1", "sa address line 1", "po attention to"]],
    },
  },
  quickbooks: {
    fingerprint: {
      // Only QuickBooks' reports have a "Transaction type" column beside "No."; a generic
      // file with Customer, Invoice no and Amount stays with the mapper, so Amount isn't
      // silently taken as the gross.
      invoices: [["customer"], ["no", "num"], ["transaction type"]],
      clients: [["customer"], ["full name"], ["phone numbers", "billing address", "shipping address"]],
    },
  },
};

/**
 * Which software a file came from, or null when no source matches every
 * group of its fingerprint or two sources match equally well.
 */
export function detectImportSource(kind: ImportKind, headers: string[]): ImportSource | null {
  const present = new Set(headers.map(normaliseHeader));
  const scores = (Object.keys(PRESETS) as ImportSource[]).map((source) => {
    const groups = PRESETS[source].fingerprint[kind];
    const hits = groups.filter((group) => group.some((h) => present.has(h))).length;
    return { source, matched: hits === groups.length, hits };
  });
  const matched = scores.filter((s) => s.matched).sort((a, b) => b.hits - a.hits);
  if (matched.length === 0) return null;
  if (matched.length > 1 && matched[0].hits === matched[1].hits) return null;
  return matched[0].source;
}

/**
 * Alfa's tax code for a sales line's tax column from Xero ("20% (VAT on
 * Income)", "Zero Rated Income", "Exempt Income", "No VAT") or QuickBooks
 * ("20.0% S", "5.0% R", "0.0% Z", "Exempt", "No VAT"). Null when the value
 * isn't one of these, so the rate decides the code as for any other import.
 */
export function sourceTaxCode(raw: string): { code: TaxCode; rate: number } | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (value.includes("reverse charge")) return { code: "reverse_charge", rate: 0 };
  if (value.includes("exempt")) return { code: "exempt", rate: 0 };
  if (value === "no vat" || value.includes("outside") || value === "none" || value === "no tax") {
    return { code: "outside_scope", rate: 0 };
  }
  if (value.includes("zero rated") || value.includes("zero-rated")) return { code: "zero_rated", rate: 0 };
  const percent = /(^|[^\d.])(20|5|0)(?:\.0+)?\s*%/.exec(value);
  if (percent) {
    if (percent[2] === "20") return { code: "standard", rate: 20 };
    if (percent[2] === "5") return { code: "reduced", rate: 5 };
    return { code: "zero_rated", rate: 0 };
  }
  if (value.includes("standard")) return { code: "standard", rate: 20 };
  if (value.includes("reduced")) return { code: "reduced", rate: 5 };
  return null;
}

const CODE_RATE: Partial<Record<TaxCode, number>> = { standard: 20, reduced: 5 };

/**
 * The source's code for a line, if it still fits the line's rate. A rate
 * changed on the review screen after import wins over the code the file gave.
 */
export function sourceCodeForRate(code: TaxCode | undefined, vatRate: number): TaxCode | undefined {
  if (!code) return undefined;
  return (CODE_RATE[code] ?? 0) === vatRate ? code : undefined;
}
