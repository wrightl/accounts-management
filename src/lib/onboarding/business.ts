/**
 * The "About your business" answers from onboarding, in everyday words.
 * Alfa works out the accounting settings from them where it can, and keeps
 * them on the company (companies.business_profile) for later suggestions.
 */

export const CLIENT_KINDS = [
  { id: "businesses", label: "Other businesses" },
  { id: "public", label: "Members of the public" },
  { id: "both", label: "Both" },
] as const;

export const PAID_BY = [
  { id: "bank_transfer", label: "Bank transfer" },
  { id: "card", label: "Card or online payments" },
  { id: "cash", label: "Cash" },
  { id: "mix", label: "A mix of these" },
] as const;

/**
 * Rough money in over a year. The edges are the Making Tax Digital for
 * Income Tax thresholds (£50,000 then £30,000) and the VAT registration
 * threshold (£90,000), so each band says something useful.
 */
export const YEARLY_INCOME = [
  { id: "under_30k", label: "Under £30,000" },
  { id: "30k_50k", label: "£30,000 to £50,000" },
  { id: "50k_75k", label: "£50,000 to £75,000" },
  { id: "75k_90k", label: "£75,000 to £90,000" },
  { id: "over_90k", label: "Over £90,000" },
] as const;

export type ClientKind = (typeof CLIENT_KINDS)[number]["id"];
export type PaidBy = (typeof PAID_BY)[number]["id"];
export type YearlyIncome = (typeof YEARLY_INCOME)[number]["id"];

export const CLIENT_KIND_IDS = CLIENT_KINDS.map((o) => o.id) as [ClientKind, ...ClientKind[]];
export const PAID_BY_IDS = PAID_BY.map((o) => o.id) as [PaidBy, ...PaidBy[]];
export const YEARLY_INCOME_IDS = YEARLY_INCOME.map((o) => o.id) as [YearlyIncome, ...YearlyIncome[]];

export interface BusinessProfile {
  /** What the business does, in the owner's words. */
  does: string | null;
  clients: ClientKind | null;
  paidBy: PaidBy | null;
  yearlyIncome: YearlyIncome | null;
}

/** The VAT registration threshold, in pounds, for the note below. */
export const VAT_THRESHOLD_GBP = 90_000;

/**
 * A short note when the money coming in is near or over the VAT threshold
 * and the business isn't registered. Null when there's nothing to say.
 */
export function vatThresholdNote(
  yearlyIncome: YearlyIncome | null,
  vatRegistered: boolean,
): string | null {
  if (vatRegistered) return null;
  if (yearlyIncome === "over_90k") {
    return "Once more than £90,000 comes in over any 12 months, you need to register for VAT within 30 days. Your accountant or HMRC's website can help you register, then turn VAT on in Settings.";
  }
  if (yearlyIncome === "75k_90k") {
    return "You're getting close to £90,000, the point where you'd need to register for VAT. Check the total for your last 12 months each month, and register within 30 days of going over it.";
  }
  return null;
}
