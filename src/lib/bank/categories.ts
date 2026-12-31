import {
  CATEGORY_CATALOGUE,
  categoryOptionGroups,
  findCategory,
  type Category,
  type CategoryOptionGroup,
} from "@/lib/categories/catalogue";

export type BankSpendingCategory = Extract<Category, { forBank: true }>["name"];

/** Built-in categories for money out of the bank, in picker order (see CATEGORY_CATALOGUE). */
export const BANK_SPENDING_CATEGORIES = CATEGORY_CATALOGUE.filter((c) => c.forBank).map(
  (c) => c.name,
) as unknown as readonly BankSpendingCategory[];

/**
 * Starling's spending categories, which still arrive on Starling imports and
 * feeds, and the built-in category each one is filed as. A null target means
 * the label isn't a spending category at all and is dropped.
 */
export const STARLING_CATEGORY_MAP: Readonly<Record<string, BankSpendingCategory | null>> = {
  ACCOUNTANCY_FEES: "Professional fees",
  ADMIN: "Office",
  BUSINESS_ENTERTAINMENT: "Client entertainment",
  CHARITY: "Charity donations",
  EQUIPMENT: "Equipment",
  FOOD_AND_DRINK: "Subsistence",
  INSURANCE: "Insurance",
  MARKETING: "Marketing",
  OTHER: "Other",
  PROFESSIONAL_SERVICES: "Professional fees",
  REVENUE: null,
  SOFTWARE_AND_SUBSCRIPTIONS: "Software",
  STAFF: "Staff costs",
  TAX: "Tax payments",
  TRAVEL: "Travel",
  WORKPLACE: "Rent and rates",
};

/** Other spellings of food and drink, all filed as Subsistence. */
const SUBSISTENCE_ALIASES = new Set(["meals", "food and drink", "food & drink"]);

export function isKnownBankCategory(value: string): value is BankSpendingCategory {
  return (BANK_SPENDING_CATEGORIES as readonly string[]).includes(value);
}

/**
 * The built-in category a label stands for: a built-in in any letter case, a
 * Starling label, or another spelling of food and drink. `undefined` when the
 * label is the business's own; `null` when it should be dropped (Starling's
 * REVENUE, which is income).
 */
export function builtinBankCategory(value: string): BankSpendingCategory | null | undefined {
  const trimmed = value.trim();
  if (trimmed in STARLING_CATEGORY_MAP) return STARLING_CATEGORY_MAP[trimmed];
  if (SUBSISTENCE_ALIASES.has(trimmed.toLowerCase())) return "Subsistence";
  const found = findCategory(trimmed);
  return found && found.forBank ? (found.name as BankSpendingCategory) : undefined;
}

/** Human-readable label for a category value. */
export function formatBankCategory(value: string | null | undefined): string {
  if (!value) return "—";
  return builtinBankCategory(value) ?? value;
}

/** Whether a value is a built-in or catalogued custom category. */
export function isSelectableBankCategory(
  value: string,
  customCategories: readonly string[],
): boolean {
  if (isKnownBankCategory(value)) return true;
  const lower = value.toLowerCase();
  return customCategories.some((c) => c.toLowerCase() === lower);
}

/** Built-in categories plus catalogued custom labels, flat, for matching and the AI. */
export function bankCategorySelectOptions(customCategories: readonly string[]): Array<{
  value: string;
  label: string;
}> {
  return bankCategoryOptionGroups(customCategories).flatMap((g) =>
    g.options.map(({ value, label }) => ({ value, label })),
  );
}

/** Built-in categories in HMRC-area groups, then the business's own, for pickers. */
export function bankCategoryOptionGroups(customCategories: readonly string[]): CategoryOptionGroup[] {
  return categoryOptionGroups(
    "bank",
    customCategories.filter((c) => builtinBankCategory(c) === undefined),
  );
}

/**
 * The expense category to start from when a bank payment is recorded as an
 * expense: its label, or null for a custom label or one that is never an
 * expense, such as Tax payments.
 */
export function expenseCategoryForBankLabel(label: string | null | undefined): string | null {
  const found = findCategory(builtinBankCategory(label ?? "") ?? label);
  return found?.forExpenses ? found.name : null;
}
