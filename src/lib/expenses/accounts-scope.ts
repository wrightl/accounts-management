import { notInArray } from "drizzle-orm";
import { expenses } from "@/db/schema";

/**
 * Expenses that count as a cost: everything except one still waiting for review
 * and a claim marked as not allowed. Every query that adds up costs uses this,
 * rather than comparing the status itself; tests/unit/expense-scope.test.ts checks.
 */
export const expenseCountsAsCost = notInArray(expenses.status, ["pending", "disallowed"]);
