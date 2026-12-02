/**
 * A CSV header as words, for matching against aliases: Xero's "*InvoiceDate"
 * and "invoice_date" both become "invoice date". Strips the "*" Xero puts on
 * required columns, splits camelCase and letters from digits ("POAddressLine1"
 * becomes "po address line 1"), and drops punctuation other than "%".
 */
export function normaliseHeader(header: string): string {
  return header
    .trim()
    .replace(/^\*+|\*+$/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}
