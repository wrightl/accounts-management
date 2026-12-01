/**
 * How a company accounts for VAT. Alfa's VAT return (roadmap item 18)
 * supports standard accounting only; cash accounting and the Flat Rate Scheme
 * come with item 20, and until then the return refuses them.
 *
 * Kept apart from the database schema so the settings form can use it in the
 * browser.
 */
export const VAT_ACCOUNTING_SCHEMES = ["standard", "cash", "flat_rate"] as const;
export type VatAccountingScheme = (typeof VAT_ACCOUNTING_SCHEMES)[number];
