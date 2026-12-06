import type { EntityType } from "@/db/schema";
import type { Permission } from "@/lib/roles";

export const STEP_IDS = [
  "start_date",
  "bank",
  "clients",
  "business_details",
  "accountant",
  "invoices",
  "expenses",
  "opening_balances",
  "shareholders",
] as const;

export type StepId = (typeof STEP_IDS)[number];

export interface StepDef {
  id: StepId;
  title: string;
  /** One line on why the step matters. */
  why: string;
  /** One line on how little is needed, shown under `why` until the step is done. */
  tip?: string;
  /** Where the step is done; null when it is done on the checklist itself. */
  href: string | null;
  /** What someone needs to do the step. Pages enforce it; the checklist only labels it. */
  permission: Permission;
  ltdOnly?: boolean;
}

export const STEPS: readonly StepDef[] = [
  {
    id: "start_date",
    title: "Choose when your records start",
    why: "Usually the first day of your financial year. Everything else is loaded from this date.",
    tip: "You don't need your whole history: just what's still open on this date and everything since.",
    href: null,
    permission: "accounts:write",
  },
  {
    id: "bank",
    title: "Import your bank statements",
    why: "A CSV for each account, from your start date. This drives cash, spending and reconciliation.",
    tip: "Download statements from your bank, not your old software. Alfa reads most UK banks' files as they come.",
    href: "/transactions?import=1&from=setup",
    permission: "accounts:write",
  },
  {
    id: "clients",
    title: "Add your clients",
    why: "Import them from a CSV, or they're created as you import invoices.",
    tip: "Only the clients you still work with. A contacts export from Xero or QuickBooks works as it is.",
    href: "/clients?import=1&from=setup",
    permission: "accounts:write",
  },
  {
    id: "business_details",
    title: "Add your logo, address and bank details",
    why: "They go on your invoices, so clients know who you are and where to pay you.",
    tip: "Your sort code and account number are in your bank's app or on a statement. The logo is optional.",
    href: "/settings/business?from=setup#details",
    permission: "settings:manage",
  },
  {
    id: "accountant",
    title: "Invite your accountant",
    why: "They see your books as you go, so questions get answered early and the year end is quicker.",
    tip: "Just their email. They get the accountant role, and you're told when they accept.",
    href: "/users/new?role=accountant&from=setup",
    permission: "users:manage",
  },
  {
    id: "invoices",
    title: "Import past invoices",
    why: "From a CSV or PDFs, so income and money owed are complete.",
    tip: "Before your start date, only the ones still unpaid. After it, all of them.",
    href: "/invoices/import?from=setup",
    permission: "accounts:write",
  },
  {
    id: "expenses",
    title: "Import past expenses",
    why: "Costs that aren't already on your bank statements, such as ones paid personally.",
    tip: "Most costs come in with your bank statements, so this is often only a few receipts.",
    href: "/expenses?import=1&from=setup",
    permission: "accounts:write",
  },
  {
    id: "opening_balances",
    title: "Enter opening balances",
    why: "Reserves and director's loan balances from your last filed accounts.",
    tip: "Your accountant has these, or they're in the trial balance for the day before your start date.",
    href: "/reserves?from=setup#opening-balances",
    permission: "books:lock",
    ltdOnly: true,
  },
  {
    id: "shareholders",
    title: "Set up your shareholders",
    why: "So dividends split correctly across the share register.",
    href: "/shareholders?from=setup",
    permission: "accounts:write",
    ltdOnly: true,
  },
];

export function isStepId(value: unknown): value is StepId {
  return typeof value === "string" && (STEP_IDS as readonly string[]).includes(value);
}

export function stepsFor(entityType: EntityType | null): StepDef[] {
  return STEPS.filter((s) => !s.ltdOnly || entityType === "limited_company");
}

export function stepDef(id: StepId): StepDef {
  return STEPS.find((s) => s.id === id)!;
}
