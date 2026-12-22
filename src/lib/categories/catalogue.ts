/**
 * The one list of spending categories, shared by expenses and money out of
 * the bank (docs/plans/categories-hmrc-alignment.md). Each has a default line
 * on HMRC's self-employment pages (the boxes a quarterly update sends) and
 * whether it is allowable against tax. A business can change the line and the
 * treatment on Income tax, Categories.
 *
 * Plain data, safe for client components. Order is the order pickers show.
 */

export const CATEGORY_GROUPS = [
  "Cost of sales",
  "Staff",
  "Travel and vehicles",
  "Premises",
  "Office and admin",
  "Marketing and entertainment",
  "Finance",
  "Other costs",
  "Not an expense",
] as const;

export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];

/** Keys of HMRC's self-employment expense lines (`periodExpenses` in the API). */
export type HmrcExpenseLineKey =
  | "costOfGoods"
  | "paymentsToSubcontractors"
  | "wagesAndStaffCosts"
  | "carVanTravelExpenses"
  | "premisesRunningCosts"
  | "maintenanceCosts"
  | "adminCosts"
  | "businessEntertainmentCosts"
  | "advertisingCosts"
  | "interestOnBankOtherLoans"
  | "financeCharges"
  | "irrecoverableDebts"
  | "professionalFees"
  | "depreciation"
  | "otherExpenses";

interface CategoryDef {
  name: string;
  group: CategoryGroup;
  /** What belongs here, in a few plain words: shown under pickers and given to the AI. */
  hint: string;
  /** HMRC line by default; null for money out that is never an expense. */
  line: HmrcExpenseLineKey | null;
  /** In the accounts, but not claimed against tax, unless the business says otherwise. */
  disallowable: boolean;
  /** Why someone should check the default line before the first quarterly update. */
  check?: string;
  /** Offered on expenses. */
  forExpenses: boolean;
  /** Offered on money out of the bank. */
  forBank: boolean;
}

export const CATEGORY_CATALOGUE = [
  {
    name: "Stock and materials",
    group: "Cost of sales",
    hint: "Goods for resale and materials used in work for customers",
    line: "costOfGoods",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Construction subcontractors",
    group: "Cost of sales",
    hint: "Payments to subcontractors under the Construction Industry Scheme (CIS)",
    line: "paymentsToSubcontractors",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Subcontractors and freelancers",
    group: "Cost of sales",
    hint: "Other people paid to do work for your customers",
    line: "otherExpenses",
    disallowable: false,
    check: "Work bought in for a particular job can go on cost of goods instead.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Staff costs",
    group: "Staff",
    hint: "Wages, salaries, pensions and other staff costs, not the owner's own pay",
    line: "wagesAndStaffCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Travel",
    group: "Travel and vehicles",
    hint: "Trains, flights, taxis, parking and hotels",
    line: "carVanTravelExpenses",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Vehicle and fuel",
    group: "Travel and vehicles",
    hint: "Fuel, insurance, repairs and servicing for a business vehicle",
    line: "carVanTravelExpenses",
    disallowable: false,
    check: "A sole trader can't claim these and mileage for the same vehicle.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Mileage",
    group: "Travel and vehicles",
    hint: "Business miles in your own vehicle at HMRC's rate per mile",
    line: "carVanTravelExpenses",
    disallowable: false,
    forExpenses: true,
    forBank: false,
  },
  {
    name: "Subsistence",
    group: "Travel and vehicles",
    hint: "Food and drink, such as meals on business trips",
    line: "carVanTravelExpenses",
    disallowable: false,
    check:
      "Meals on business trips are allowable travel costs. Meals with clients are business entertainment, which isn't allowable: put those in Client entertainment.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Rent and rates",
    group: "Premises",
    hint: "Rent, business rates and coworking space",
    line: "premisesRunningCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Utilities",
    group: "Premises",
    hint: "Power, water and heating for business premises",
    line: "premisesRunningCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Insurance",
    group: "Premises",
    hint: "Business insurance, such as public liability or professional indemnity",
    line: "premisesRunningCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Use of home",
    group: "Premises",
    hint: "Working from home: HMRC's flat rate, or a company's allowance to a director",
    line: "premisesRunningCosts",
    disallowable: false,
    forExpenses: true,
    forBank: false,
  },
  {
    name: "Repairs and maintenance",
    group: "Premises",
    hint: "Repairs to premises and equipment, not improvements",
    line: "maintenanceCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Office",
    group: "Office and admin",
    hint: "Stationery, postage and printing",
    line: "adminCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Phone and internet",
    group: "Office and admin",
    hint: "Phone, mobile and broadband bills",
    line: "adminCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Software",
    group: "Office and admin",
    hint: "Software and online services",
    line: "adminCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Marketing",
    group: "Marketing and entertainment",
    hint: "Advertising, websites and promotion",
    line: "advertisingCosts",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Client entertainment",
    group: "Marketing and entertainment",
    hint: "Meals, drinks and events with clients or suppliers",
    line: "businessEntertainmentCosts",
    disallowable: true,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Loan interest",
    group: "Finance",
    hint: "Interest on business loans, not the repayments",
    line: "interestOnBankOtherLoans",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Bank charges",
    group: "Finance",
    hint: "Bank, card and payment provider fees",
    line: "financeCharges",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Professional fees",
    group: "Other costs",
    hint: "Accountants, solicitors and other advisers",
    line: "professionalFees",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Equipment",
    group: "Other costs",
    hint: "Computers, tools and furniture",
    line: "otherExpenses",
    disallowable: false,
    check:
      "On the cash basis equipment is usually an allowable expense. On traditional accounting, equipment over your fixed asset threshold is shown as disallowable and claimed through capital allowances at the year end.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Training",
    group: "Other costs",
    hint: "Courses and training for skills used in the business",
    line: "otherExpenses",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Subscriptions and memberships",
    group: "Other costs",
    hint: "Trade bodies, professional memberships and publications",
    line: "otherExpenses",
    disallowable: false,
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Charity donations",
    group: "Other costs",
    hint: "Donations to charity",
    line: "otherExpenses",
    disallowable: true,
    check:
      "Sole traders get tax relief on donations through Gift Aid, not the business accounts. Limited companies deduct them separately on the company tax return.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Other",
    group: "Other costs",
    hint: "Anything that doesn't fit elsewhere",
    line: "otherExpenses",
    disallowable: false,
    check: "Check what these costs were: some may belong on a more specific line, or not be allowable.",
    forExpenses: true,
    forBank: true,
  },
  {
    name: "Tax payments",
    group: "Not an expense",
    hint: "Payments to HMRC: income tax, National Insurance, VAT or corporation tax",
    line: null,
    disallowable: false,
    forExpenses: false,
    forBank: true,
  },
] as const satisfies readonly CategoryDef[];

export type Category = (typeof CATEGORY_CATALOGUE)[number];
export type CategoryName = Category["name"];

const BY_LOWER_NAME = new Map<string, Category>(CATEGORY_CATALOGUE.map((c) => [c.name.toLowerCase(), c]));

/** The catalogue entry for a name, matched without regard to case. */
export function findCategory(value: string | null | undefined): Category | undefined {
  if (!value) return undefined;
  return BY_LOWER_NAME.get(value.trim().toLowerCase());
}

/** Flat-rate claims are worked out, never paid, so nothing can refund them. */
const NOT_REFUNDABLE = new Set(["Mileage", "Use of home"]);

/** Expense categories a refund can reduce, in catalogue order. */
export const REFUND_CATEGORIES: readonly string[] = CATEGORY_CATALOGUE.filter(
  (c) => c.forExpenses && !NOT_REFUNDABLE.has(c.name),
).map((c) => c.name);

/** The catalogue spelling of a category a refund can reduce, or null. */
export function refundCategoryName(value: string | null | undefined): string | null {
  const found = findCategory(value);
  return found && found.forExpenses && !NOT_REFUNDABLE.has(found.name) ? found.name : null;
}

function isRefundCategory(name: string): boolean {
  return refundCategoryName(name) !== null;
}

export interface CategoryOption {
  value: string;
  label: string;
  hint?: string;
}

export interface CategoryOptionGroup {
  group: string;
  options: CategoryOption[];
}

/**
 * Picker options in HMRC-area groups, for expenses or for bank payments.
 * Custom labels (bank only) come last under "Your own categories".
 */
export function categoryOptionGroups(
  kind: "expense" | "bank" | "refund",
  customCategories: readonly string[] = [],
): CategoryOptionGroup[] {
  const groups: CategoryOptionGroup[] = [];
  for (const group of CATEGORY_GROUPS) {
    const options = CATEGORY_CATALOGUE.filter(
      (c) =>
        c.group === group &&
        (kind === "bank" ? c.forBank : kind === "refund" ? isRefundCategory(c.name) : c.forExpenses),
    ).map((c) => ({ value: c.name, label: c.name, hint: c.hint }));
    if (options.length) groups.push({ group, options });
  }
  const custom = customCategories.filter((c) => !findCategory(c));
  if (custom.length) {
    groups.push({ group: "Your own categories", options: custom.map((c) => ({ value: c, label: c })) });
  }
  return groups;
}
