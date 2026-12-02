import type { StepId } from "./steps";

/**
 * Where to find each export when moving from another system. Menu names are
 * written plainly and hedged, as they move between versions of the other
 * software; the importers recognise these files as they come, so nobody has
 * to reshape them.
 */

export type MoveSource = "xero" | "quickbooks" | "spreadsheets";

export interface MoveGuide {
  source: MoveSource;
  label: string;
  /** What to export for each step, in checklist order. */
  exports: { step: StepId; text: string }[];
  /** Said once, after the exports. */
  beforeYouCancel: string | null;
}

export const MOVE_GUIDES: readonly MoveGuide[] = [
  {
    source: "xero",
    label: "Xero",
    exports: [
      { step: "bank", text: "Download statements from your bank for each account, from your start date." },
      { step: "clients", text: "In Contacts, open all contacts and choose Export. Import the file as it is." },
      {
        step: "invoices",
        text: "In the sales invoices list, choose Export. Import the file as it is; Alfa picks up the columns and VAT.",
      },
      {
        step: "opening_balances",
        text: "In Reports, run the Trial Balance for the day before your start date, or ask your accountant for it.",
      },
    ],
    beforeYouCancel:
      "Before you cancel Xero, save PDFs of your reports and past invoices so you have them if you need them later.",
  },
  {
    source: "quickbooks",
    label: "QuickBooks",
    exports: [
      { step: "bank", text: "Download statements from your bank for each account, from your start date." },
      {
        step: "clients",
        text: "In Reports, run the Customer Contact List and export it as CSV. Import the file as it is.",
      },
      {
        step: "invoices",
        text: "In Reports, run the Invoice List and export it as CSV. Import the file as it is; Alfa picks up the columns and VAT.",
      },
      {
        step: "opening_balances",
        text: "In Reports, run the Trial Balance for the day before your start date, or ask your accountant for it.",
      },
    ],
    beforeYouCancel:
      "Before you cancel QuickBooks, save PDFs of your reports and past invoices so you have them if you need them later.",
  },
  {
    source: "spreadsheets",
    label: "Spreadsheets",
    exports: [
      { step: "bank", text: "Download statements from your bank for each account, from your start date." },
      { step: "clients", text: "Use the clients template on the import screen, or let clients come in with your invoices." },
      { step: "invoices", text: "Use the invoice template, or upload your invoice PDFs and let Alfa read them." },
      { step: "opening_balances", text: "Your accountant has these figures from your last filed accounts." },
    ],
    beforeYouCancel: null,
  },
];

/** What moving takes. Opening balances are only asked of limited companies, so they're named only when that step is in the checklist. */
export function moveIntro(stepIds: readonly string[]): string {
  const things = [
    "your bank statements from your start date",
    "the clients you still work with",
    "unpaid invoices from before it",
    ...(stepIds.includes("opening_balances") ? ["your opening balances"] : []),
  ];
  const count = things.length === 4 ? "four" : "three";
  return `You only need ${count} things: ${things.slice(0, -1).join(", ")}, and ${things[things.length - 1]}.`;
}
