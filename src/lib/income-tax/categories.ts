/**
 * HMRC's self-employment expense lines and how Alfa's categories map to them
 * (roadmap item 19, PR 2). The lines are the ones HMRC's Self Employment
 * Business API takes in a cumulative period summary, which match the boxes on
 * the SA103 self-employment pages.
 */

import { CATEGORY_CATALOGUE, type HmrcExpenseLineKey } from "@/lib/categories/catalogue";

export const HMRC_EXPENSE_LINES = [
  "costOfGoods",
  "paymentsToSubcontractors",
  "wagesAndStaffCosts",
  "carVanTravelExpenses",
  "premisesRunningCosts",
  "maintenanceCosts",
  "adminCosts",
  "businessEntertainmentCosts",
  "advertisingCosts",
  "interestOnBankOtherLoans",
  "financeCharges",
  "irrecoverableDebts",
  "professionalFees",
  "depreciation",
  "otherExpenses",
] as const;

export type HmrcExpenseLine = (typeof HMRC_EXPENSE_LINES)[number];

// The catalogue's line keys and HMRC's lines must be the same set.
type _SameLines = [HmrcExpenseLine] extends [HmrcExpenseLineKey]
  ? [HmrcExpenseLineKey] extends [HmrcExpenseLine]
    ? true
    : never
  : never;
const _sameLines: _SameLines = true;
void _sameLines;

export function isHmrcExpenseLine(value: string): value is HmrcExpenseLine {
  return (HMRC_EXPENSE_LINES as readonly string[]).includes(value);
}

/** HMRC's own wording for each line, shortened where it is long. */
export const HMRC_LINE_LABEL: Record<HmrcExpenseLine, string> = {
  costOfGoods: "Cost of goods bought for resale or used",
  paymentsToSubcontractors: "Payments to construction subcontractors",
  wagesAndStaffCosts: "Wages, salaries and other staff costs",
  carVanTravelExpenses: "Car, van and travel expenses",
  premisesRunningCosts: "Rent, rates, power and insurance",
  maintenanceCosts: "Repairs of property and equipment",
  adminCosts: "Phone, stationery and other office costs",
  businessEntertainmentCosts: "Business entertainment",
  advertisingCosts: "Advertising",
  interestOnBankOtherLoans: "Interest on bank and other loans",
  financeCharges: "Bank, credit card and other financial charges",
  irrecoverableDebts: "Irrecoverable debts written off",
  professionalFees: "Accountancy, legal and other professional fees",
  depreciation: "Depreciation and loss or profit on sale of assets",
  otherExpenses: "Other business expenses",
};

/** Expenses with no category, so they can be mapped like a category. */
export const UNCATEGORISED = "No category";

export interface CategoryMapping {
  line: HmrcExpenseLine;
  /** The whole category is disallowable: in the accounts, but not claimed against tax. */
  disallowable: boolean;
}

interface DefaultMapping extends CategoryMapping {
  /** Why an accountant should check it before the first update. Absent when the mapping is plain. */
  check?: string;
}

/**
 * Where each Alfa expense category goes unless the business changes it, from
 * CATEGORY_CATALOGUE. The ones with a `check` aren't certain: they depend on
 * what the costs actually were, so they're flagged until someone confirms them.
 */
export const DEFAULT_CATEGORY_MAPPING: Record<string, DefaultMapping> = {
  ...Object.fromEntries(
    CATEGORY_CATALOGUE.filter((c) => c.forExpenses).map((c): [string, DefaultMapping] => [
      c.name,
      {
        line: c.line as HmrcExpenseLine,
        disallowable: c.disallowable,
        ...("check" in c ? { check: c.check } : {}),
      },
    ]),
  ),
  [UNCATEGORISED]: {
    line: "otherExpenses",
    disallowable: false,
    check: "These expenses have no category. Give each one a category, or confirm they're other business expenses.",
  },
};

/** Write-offs on invoices have a fixed line: they aren't categories anyone chooses. */
export const WRITE_OFF_LINE: Record<"bank_charges" | "bad_debt" | "fx_difference", HmrcExpenseLine> = {
  bank_charges: "financeCharges",
  bad_debt: "irrecoverableDebts",
  fx_difference: "otherExpenses",
};

export interface ResolvedMapping extends CategoryMapping {
  /** The business has saved its own choice for this category. */
  confirmed: boolean;
  /** Why the default needs checking, while it hasn't been confirmed. */
  check: string | null;
}

/**
 * The mapping for one category: the business's saved choice, or the default.
 * A category Alfa doesn't know (only possible for old data) falls back to
 * other business expenses and is flagged.
 */
export function resolveMapping(category: string, saved: ReadonlyMap<string, CategoryMapping>): ResolvedMapping {
  const own = saved.get(category);
  if (own) return { ...own, confirmed: true, check: null };
  const fallback = DEFAULT_CATEGORY_MAPPING[category] ?? {
    line: "otherExpenses" as const,
    disallowable: false,
    check: "Alfa doesn't know this category. Check which line it belongs on.",
  };
  return { line: fallback.line, disallowable: fallback.disallowable, confirmed: false, check: fallback.check ?? null };
}
