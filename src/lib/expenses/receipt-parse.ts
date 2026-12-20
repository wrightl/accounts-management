import {
  EXPENSE_CATEGORIES,
  isExpenseCategory,
  type ExpenseCategory,
} from "@/lib/expenses/categories";
import { parseCardLast4 } from "@/lib/expenses/payment-source";

export type ReceiptExtraction = {
  description?: string;
  amountPounds?: string;
  spentAt?: string;
  category?: ExpenseCategory;
  merchant?: string;
  /** ISO-ish currency code detected on the receipt, e.g. GBP, USD, EUR. */
  currency?: string;
  /** Last four digits of the card the receipt was paid with, when shown. */
  cardLast4?: string;
  /** VAT the receipt shows in total, in its own currency, e.g. "2.00". */
  vatPounds?: string;
  confidence: "high" | "partial" | "none";
};

/** True when a detected currency is present and not sterling. */
export function isForeignCurrency(code: string | null | undefined): boolean {
  if (!code) return false;
  return code.trim().toUpperCase() !== "GBP";
}

const CURRENCY_MARKERS: { code: string; patterns: RegExp[] }[] = [
  { code: "GBP", patterns: [/£/, /\bGBP\b/i, /\bpounds?\b/i, /\bsterling\b/i] },
  { code: "USD", patterns: [/\$/, /\bUSD\b/i, /\bUS\$/i, /\bdollars?\b/i] },
  { code: "EUR", patterns: [/€/, /\bEUR\b/i, /\beuros?\b/i] },
  { code: "AUD", patterns: [/\bAUD\b/i, /\bA\$/] },
  { code: "CAD", patterns: [/\bCAD\b/i, /\bC\$/] },
  { code: "CHF", patterns: [/\bCHF\b/i] },
  { code: "JPY", patterns: [/¥/, /\bJPY\b/i, /\byen\b/i] },
  { code: "INR", patterns: [/₹/, /\bINR\b/i, /\brupees?\b/i] },
  { code: "SEK", patterns: [/\bSEK\b/i] },
  { code: "NOK", patterns: [/\bNOK\b/i] },
  { code: "DKK", patterns: [/\bDKK\b/i] },
  { code: "PLN", patterns: [/\bPLN\b/i, /\bzł/i] },
];

/**
 * Detect currency markers in OCR / email text.
 * If any non-GBP currency is present, returns that code (first match) so
 * reviewers can be warned; otherwise returns GBP when sterling is found.
 */
export function detectReceiptCurrency(text: string): string | undefined {
  if (!text.trim()) return undefined;
  const found: string[] = [];
  for (const { code, patterns } of CURRENCY_MARKERS) {
    if (patterns.some((re) => re.test(text))) {
      found.push(code);
    }
  }
  if (found.length === 0) return undefined;
  return found.find((c) => c !== "GBP") ?? "GBP";
}

export function normalizeCurrencyCode(
  raw: string | null | undefined,
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(trimmed)) return undefined;
  return trimmed;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const CATEGORY_KEYWORDS: { category: ExpenseCategory; keywords: string[] }[] = [
  {
    category: "Vehicle and fuel",
    keywords: ["fuel", "petrol", "diesel", "shell", "bp ", "esso", "texaco", "mot ", "kwik fit", "halfords"],
  },
  {
    category: "Travel",
    keywords: ["uber", "lyft", "taxi", "train", "rail", "flight", "airline", "hotel", "parking"],
  },
  {
    category: "Subsistence",
    keywords: ["restaurant", "cafe", "coffee", "starbucks", "pret", "deliveroo", "just eat", "ubereats", "lunch", "dinner"],
  },
  {
    category: "Phone and internet",
    keywords: ["vodafone", "ee limited", "telefonica", "virgin media", "sky broadband", "broadband", "mobile phone"],
  },
  {
    category: "Software",
    keywords: ["aws", "amazon web", "github", "vercel", "google cloud", "microsoft", "adobe", "slack", "notion", "figma", "subscription", "saas"],
  },
  {
    category: "Office",
    keywords: ["staples", "office", "stationery", "paper", "printer", "post office", "royal mail"],
  },
  {
    category: "Marketing",
    keywords: ["advert", "ads", "facebook", "linkedin", "google ads", "marketing", "campaign"],
  },
  {
    category: "Insurance",
    keywords: ["insurance", "aviva", "hiscox", "axa", "simply business"],
  },
  {
    category: "Utilities",
    keywords: ["electricity", "british gas", "octopus energy", "edf", "water bill", "thames water"],
  },
  {
    category: "Professional fees",
    keywords: ["accountant", "legal", "solicitor", "consultant", "professional", "accounting"],
  },
  {
    category: "Equipment",
    keywords: ["apple store", "currys", "amazon", "hardware", "computer", "laptop", "monitor"],
  },
  {
    category: "Training",
    keywords: ["course", "training", "udemy", "pluralsight", "conference", "workshop"],
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toIsoDate(year: number, month: number, day: number): string | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) {
    return undefined;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Numeric `a/b/yyyy`. A part over 12 can only be the day, which settles the
 * order; otherwise (e.g. 03/04/2026) fall back to `monthFirst`.
 */
function parseNumericMatch(match: RegExpMatchArray, monthFirst: boolean): string | undefined {
  const first = Number(match[1]);
  const second = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  if (first > 12) return toIsoDate(year, second, first);
  if (second > 12) return toIsoDate(year, first, second);
  return monthFirst ? toIsoDate(year, first, second) : toIsoDate(year, second, first);
}

/**
 * First receipt date in the text as YYYY-MM-DD. Numeric dates are read day
 * first (UK) unless only month-first fits, or the receipt is in dollars and the
 * date is ambiguous. Named months work either way round ("20 Oct 2026",
 * "Oct 20, 2026").
 */
export function parseReceiptDate(text: string): string | undefined {
  const monthFirst = detectReceiptCurrency(text) === "USD";
  const labeled = text.match(
    /(?:Document Date|Invoice Date|Tax Invoice Date|Transaction Date|Date)[:\s]*(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i,
  );
  if (labeled?.[1]) {
    const numeric = labeled[1].match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (numeric) {
      const iso = parseNumericMatch(numeric, monthFirst);
      if (iso) return iso;
    }
  }

  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const numeric = line.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
    if (numeric) {
      const iso = parseNumericMatch(numeric, monthFirst);
      if (iso) return iso;
    }

    const ymd = line.match(/\b(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})\b/);
    if (ymd) {
      const iso = toIsoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
      if (iso) return iso;
    }

    const named = line.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{2,4})\b/i);
    if (named) {
      const day = Number(named[1]);
      const month = MONTHS[named[2].toLowerCase()];
      if (month) {
        let year = Number(named[3]);
        if (year < 100) year += 2000;
        const iso = toIsoDate(year, month, day);
        if (iso) return iso;
      }
    }

    for (const monthNamed of line.matchAll(
      /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi,
    )) {
      const month = MONTHS[monthNamed[1].toLowerCase()];
      if (!month) continue;
      const iso = toIsoDate(Number(monthNamed[3]), month, Number(monthNamed[2]));
      if (iso) return iso;
    }
  }

  return undefined;
}

export function parseReceiptAmount(text: string): string | undefined {
  const candidates: number[] = [];
  const amountPatterns = [
    /(?:total|amount due|balance due|grand total|to pay)[^\d]{0,60}(\d+[.,]\d{2})/gi,
    /GBP\s*(\d+[.,]\d{2})/gi,
    /£\s*(\d+[.,]\d{2})/g,
    /(\d+[.,]\d{2})\s*(?:GBP|£)/gi,
  ];

  for (const pattern of amountPatterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[1]?.replace(",", ".");
      if (!raw) continue;
      const value = Number(raw);
      if (Number.isFinite(value) && value > 0 && value < 1_000_000) {
        candidates.push(value);
      }
    }
  }

  if (candidates.length === 0) return undefined;
  const max = Math.max(...candidates);
  return max.toFixed(2);
}

/** A VAT registration number line, not an amount: "VAT No", "VAT Reg", "VAT number". */
const VAT_NUMBER_LINE = /\bvat\s*(?:reg(?:istration)?|no\b|number|#)/i;
/** A total that includes or excludes VAT, not the VAT itself. */
const VAT_TOTAL_LINE = /\b(?:inc|incl|including|ex|excl|excluding|exc|plus|\+)\.?\s*vat\b/i;

/**
 * The VAT a receipt shows in total, e.g. "VAT 20% 2.00" or "Total VAT £2.00".
 * Skips VAT numbers, percentages and totals "inc VAT". When a receipt lists VAT
 * per rate and a total, the largest figure is the total. Never more than the
 * amount paid.
 */
export function parseReceiptVat(text: string, amountPounds?: string): string | undefined {
  const total = amountPounds ? Number(amountPounds) : undefined;
  const candidates: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const vatAt = line.search(/\bvat\b/i);
    if (vatAt < 0 || VAT_NUMBER_LINE.test(line) || VAT_TOTAL_LINE.test(line)) continue;
    // The first amount after "VAT" on the line, skipping a rate such as "20%"
    // or "20.00%", so "Subtotal 10.00 VAT 2.00 Total 12.00" reads 2.00.
    for (const match of line.slice(vatAt).matchAll(/(?<![\d.,])(\d{1,6}[.,]\d{2})(?![\d])(\s*%)?/g)) {
      if (match[2]) continue;
      const value = Number(match[1]!.replace(",", "."));
      if (Number.isFinite(value) && value > 0 && !(total !== undefined && Number.isFinite(total) && value >= total)) {
        candidates.push(value);
      }
      break;
    }
  }
  if (candidates.length === 0) return undefined;
  return Math.max(...candidates).toFixed(2);
}

const MERCHANT_SKIP =
  /^(receipt|invoice|tax|vat|total|date|time|tel|phone|www\.|http|billing summary|summary|sold to|bill to|payment instructions|questions on)/i;

export function parseReceiptMerchant(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3);

  const companyLine = lines.slice(0, 15).find(
    (line) =>
      !/^\d/.test(line) &&
      !MERCHANT_SKIP.test(line) &&
      /(?:Limited|Ltd\.?|LLC|Inc\.?|PLC)\b/i.test(line) &&
      line.length <= 80,
  );
  if (companyLine) return companyLine;

  for (const line of lines.slice(0, 12)) {
    if (/^\d/.test(line)) continue;
    if (MERCHANT_SKIP.test(line)) continue;
    if (/^[£$€]/.test(line)) continue;
    if (line.length > 80) continue;
    return line;
  }

  return undefined;
}

function keywordMatches(text: string, keyword: string): boolean {
  const trimmed = keyword.trim().toLowerCase();
  if (/\s/.test(trimmed)) {
    return text.includes(trimmed);
  }
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

export function inferReceiptCategory(text: string): ExpenseCategory | undefined {
  const lower = text.toLowerCase();
  for (const { category, keywords } of CATEGORY_KEYWORDS) {
    if (keywords.some((kw) => keywordMatches(lower, kw))) {
      return category;
    }
  }
  return undefined;
}

export function parseReceiptText(text: string): ReceiptExtraction {
  const merchant = parseReceiptMerchant(text);
  const amountPounds = parseReceiptAmount(text);
  const spentAt = parseReceiptDate(text);
  const category = inferReceiptCategory(text);
  const currency = detectReceiptCurrency(text);
  const cardLast4 = parseCardLast4(text);
  const vatPounds = parseReceiptVat(text, amountPounds);
  const description = merchant;

  const fields = [description, amountPounds, spentAt, category].filter(Boolean);
  let confidence: ReceiptExtraction["confidence"] = "none";
  if (fields.length >= 3) confidence = "high";
  else if (fields.length >= 1) confidence = "partial";

  return {
    description,
    amountPounds,
    spentAt,
    category,
    merchant,
    currency,
    cardLast4,
    vatPounds,
    confidence,
  };
}

export function normalizeAiExtraction(raw: {
  description?: string | null;
  amountPounds?: string | null;
  spentAt?: string | null;
  category?: string | null;
  merchant?: string | null;
  currency?: string | null;
  cardLast4?: string | null;
  vatPounds?: string | null;
}): ReceiptExtraction {
  const description = raw.description?.trim() || raw.merchant?.trim() || undefined;
  const amountPounds = raw.amountPounds?.trim() || undefined;
  const spentAt = raw.spentAt?.match(/^\d{4}-\d{2}-\d{2}$/) ? raw.spentAt : undefined;
  // A receipt is never a mileage claim, which only the miles make.
  const category =
    raw.category && isExpenseCategory(raw.category) && raw.category !== "Mileage" ? raw.category : undefined;
  const currency = normalizeCurrencyCode(raw.currency);
  const cardDigits = raw.cardLast4?.replace(/\D/g, "") ?? "";
  const cardLast4 = cardDigits.length === 4 ? cardDigits : undefined;
  const vatRaw = raw.vatPounds?.replace(/[^\d.]/g, "") ?? "";
  const vatValue = Number(vatRaw);
  const vatPounds =
    vatRaw && Number.isFinite(vatValue) && vatValue > 0 && (!amountPounds || vatValue < Number(amountPounds))
      ? vatValue.toFixed(2)
      : undefined;

  const fields = [description, amountPounds, spentAt, category].filter(Boolean);
  let confidence: ReceiptExtraction["confidence"] = "none";
  if (fields.length >= 3) confidence = "high";
  else if (fields.length >= 1) confidence = "partial";

  return {
    description,
    amountPounds,
    spentAt,
    category,
    merchant: raw.merchant?.trim() || undefined,
    currency,
    cardLast4,
    vatPounds,
    confidence,
  };
}

export function receiptOcrProviderLabel(provider: string, model?: string): string {
  if (provider === "ai_gateway") {
    return model
      ? `Vercel AI Gateway (${model})`
      : "Vercel AI Gateway";
  }
  return "Local extraction (PDF text + Tesseract for images)";
}

export function isReceiptOcrProvider(value: string): value is "local" | "ai_gateway" {
  return value === "local" || value === "ai_gateway";
}

export { EXPENSE_CATEGORIES };
