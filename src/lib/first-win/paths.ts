import type { EntityType } from "@/db/schema";

/**
 * The three "first win" paths offered straight after sign-up (plan 7). The
 * person picks the one they came for; each ends on a page with a real result.
 */
export const FIRST_WIN_PATHS = ["get_paid", "take_out", "sort_bank"] as const;
export type FirstWinPath = (typeof FIRST_WIN_PATHS)[number];

export function isFirstWinPath(value: unknown): value is FirstWinPath {
  return typeof value === "string" && (FIRST_WIN_PATHS as readonly string[]).includes(value);
}

export interface FirstWinChoice {
  id: FirstWinPath;
  title: string;
  description: string;
}

export function firstWinChoices(entityType: EntityType): FirstWinChoice[] {
  return [
    {
      id: "get_paid",
      title: "Get paid",
      description: "Add a client and make your first invoice on one screen, then check it and send it.",
    },
    {
      id: "take_out",
      title: "Know what I can take out",
      description:
        entityType === "limited_company"
          ? "Bring in your bank, then see how much is safe to pay yourself."
          : "Bring in your bank, then see your profit so far and a rough idea of the tax to put aside.",
    },
    {
      id: "sort_bank",
      title: "Sort out my bank",
      description: "Bring in your bank, then accept Alfa's categories for your payments.",
    },
  ];
}

/** Where a bank path ends once the bank is in. */
export function firstWinDestination(path: Exclude<FirstWinPath, "get_paid">, entityType: EntityType): string {
  if (path === "sort_bank") return "/bookkeeper";
  return entityType === "limited_company" ? "/safe-to-pay" : "/income-tax";
}

/** How long after sign-up the dashboard keeps offering the first step. */
export const FIRST_WIN_OFFER_DAYS = 30;
