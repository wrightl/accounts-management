import { CATEGORY_CATALOGUE, type Category } from "@/lib/categories/catalogue";

export type ExpenseCategory = Extract<Category, { forExpenses: true }>["name"];

/** Categories an expense can have, in picker order (see CATEGORY_CATALOGUE). */
export const EXPENSE_CATEGORIES = CATEGORY_CATALOGUE.filter((c) => c.forExpenses).map(
  (c) => c.name,
) as unknown as readonly [ExpenseCategory, ...ExpenseCategory[]];

export function isExpenseCategory(value: string): value is ExpenseCategory {
  return (EXPENSE_CATEGORIES as readonly string[]).includes(value);
}

/** Every mileage claim is filed as Mileage. */
export const MILEAGE_CATEGORY: ExpenseCategory = "Mileage";

export type ExpenseStatus =
  | "pending"
  | "recorded"
  | "reimbursable"
  | "reimbursed"
  | "company_paid"
  | "disallowed"
  | "in_opening_balance";

export function expenseStatusLabel(status: ExpenseStatus): string {
  switch (status) {
    case "pending":
      return "Pending review";
    case "recorded":
      return "Recorded";
    case "reimbursable":
      return "Reimbursable";
    case "reimbursed":
      return "Reimbursed";
    case "company_paid":
      return "Company paid";
    case "disallowed":
      return "Not allowed";
    case "in_opening_balance":
      return "Included in opening balances";
  }
}
