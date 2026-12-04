/**
 * Everyday words for accounting terms, used by `<Term>` when someone turns on
 * plain language (Profile → Make Alfa easier), and listed in Help as a glossary.
 *
 * Each entry keeps the formal word too, so people still learn what their
 * accountant and HMRC call it. Wording is a first draft: have an accountant
 * check any change before it ships.
 */
export interface PlainWord {
  /** The word an accountant or HMRC uses. */
  formal: string;
  /** The everyday words shown instead, in the same case as `formal`. */
  plain: string;
  /** One line on what it means. */
  meaning: string;
  /** One line on why it matters to the business. */
  why: string;
  /**
   * A shorter plain word for tight spaces such as the sidebar, which fits
   * about 20 characters. Falls back to `plain`.
   */
  short?: string;
  /** Plural forms share their singular's entry in the Help glossary. */
  pluralOf?: string;
}

export const PLAIN_WORDS = {
  receivables: {
    formal: "Receivables",
    plain: "Money owed to you",
    meaning: "Invoices you've sent that clients haven't paid yet.",
    why: "It's money you've earned but can't spend until it arrives.",
  },
  agedReceivables: {
    formal: "Aged receivables",
    plain: "Unpaid invoices by age",
    meaning: "Money owed to you, grouped by how long each invoice has been unpaid.",
    why: "The older an invoice gets, the less likely it is to be paid, so chase the oldest first.",
  },
  reconcile: {
    formal: "Reconcile",
    plain: "Match to the bank",
    meaning: "Linking each bank payment to the invoice, expense or other record it belongs to.",
    why: "It proves your records agree with what really went in and out of the bank.",
  },
  reconciliation: {
    formal: "Reconciliation",
    plain: "Bank match",
    meaning: "Whether a bank payment is linked to the invoice, expense or other record it belongs to.",
    why: "Matched payments are the ones your accountant can trust without checking.",
  },
  reconciled: {
    formal: "Reconciled",
    plain: "Matched to the bank",
    meaning: "This payment is linked to the record it belongs to.",
    why: "Matched payments are the ones your accountant can trust without checking.",
  },
  unreconciled: {
    formal: "Unreconciled",
    plain: "Not yet matched",
    meaning: "A bank payment that isn't linked to an invoice, expense or other record yet.",
    why: "Until it's matched, your profit and tax figures may be missing it.",
  },
  profitAndLoss: {
    formal: "Profit and loss",
    plain: "Earnings and spending",
    meaning: "What you earned, minus what you spent, over a period.",
    why: "It shows whether the business made money, and it's what tax is worked out from.",
  },
  turnover: {
    formal: "Turnover",
    plain: "Total sales",
    meaning: "Everything you've invoiced or sold, before taking off any costs.",
    why: "HMRC uses it for things like the VAT registration threshold.",
  },
  netProfit: {
    formal: "Net profit",
    plain: "What's left after costs",
    meaning: "Income minus all business costs.",
    why: "This is the figure tax is based on, and what's available to pay yourself from.",
  },
  retainedEarnings: {
    formal: "Retained earnings",
    plain: "Profit kept in the company",
    meaning: "Profit from this year and past years that hasn't been paid out as dividends.",
    why: "A limited company can only pay dividends out of this.",
  },
  reserves: {
    formal: "Reserves",
    plain: "Money set aside",
    meaning: "Money kept back for bills you know are coming, such as tax.",
    why: "It stops a tax bill coming as a surprise you can't pay.",
  },
  corporationTax: {
    formal: "Corporation Tax",
    plain: "Company tax on profit",
    meaning: "The tax a limited company pays on its profit each year.",
    why: "It's usually due 9 months and 1 day after your financial year ends.",
  },
  vat: {
    formal: "VAT",
    plain: "VAT (sales tax)",
    meaning: "A tax you add to your prices and pass on to HMRC, after taking off VAT you've paid on costs.",
    why: "The VAT you collect isn't yours to spend: it belongs to HMRC.",
  },
  vatReturn: {
    formal: "VAT return",
    plain: "VAT report to HMRC",
    meaning: "A report, usually every 3 months, of VAT you charged and VAT you paid.",
    why: "Filing late or paying late can lead to penalties and interest.",
  },
  reverseCharge: {
    formal: "Reverse charge",
    plain: "VAT you account for yourself",
    meaning: "For some services bought from abroad, you record the VAT instead of the supplier charging it.",
    why: "It usually cancels out, but it still has to appear on your VAT return.",
  },
  cashBasis: {
    formal: "Cash basis",
    plain: "Count money when it moves",
    meaning: "Income and costs count when money actually arrives or leaves, not when you invoice or are billed.",
    why: "It's simpler and means you don't pay tax on money you haven't received yet.",
  },
  dividend: {
    formal: "Dividend",
    plain: "Payment from company profit",
    meaning: "Money a limited company pays its shareholders out of profit it has kept.",
    why: "It's often a tax-efficient way to pay yourself, but only if there's enough profit.",
  },
  dividends: {
    short: "Profit paid out",
    pluralOf: "dividend",
    formal: "Dividends",
    plain: "Payments from company profit",
    meaning: "Money a limited company pays its shareholders out of profit it has kept.",
    why: "They're often a tax-efficient way to pay yourself, but only if there's enough profit.",
  },
  shareholders: {
    formal: "Shareholders",
    plain: "Company owners",
    meaning: "The people who own shares in the company.",
    why: "Dividends are shared out between them in proportion to their shares.",
  },
  directorsLoan: {
    formal: "Director's loan",
    plain: "Money between you and the company",
    meaning: "Money you've taken from or put into the company that isn't salary, dividends or expenses.",
    why: "If you owe the company money at the year end, there can be extra tax to pay.",
  },
  directorsLoans: {
    short: "You and the company",
    pluralOf: "directorsLoan",
    formal: "Director's loans",
    plain: "Money between you and the company",
    meaning: "Money you've taken from or put into the company that isn't salary, dividends or expenses.",
    why: "If you owe the company money at the year end, there can be extra tax to pay.",
  },
  overdrawn: {
    formal: "Overdrawn",
    plain: "You owe the company",
    meaning: "You've taken out more than the company owes you.",
    why: "It needs paying back, usually within 9 months of the year end, to avoid extra tax.",
  },
  reimbursement: {
    formal: "Reimbursement",
    plain: "Paying someone back",
    meaning: "Repaying someone who bought something for the business with their own money.",
    why: "It's a business cost, and the person isn't taxed on getting their money back.",
  },
  reimbursements: {
    pluralOf: "reimbursement",
    formal: "Reimbursements",
    plain: "Paying people back",
    meaning: "Repaying people who bought things for the business with their own money.",
    why: "They're business costs, and nobody is taxed on getting their own money back.",
  },
  creditNote: {
    formal: "Credit note",
    plain: "Invoice reduction",
    meaning: "A document that cancels all or part of an invoice you've sent.",
    why: "It keeps your records honest when a client gets a refund or a discount after invoicing.",
  },
  creditNotes: {
    pluralOf: "creditNote",
    formal: "Credit notes",
    plain: "Invoice reductions",
    meaning: "Documents that cancel all or part of invoices you've sent.",
    why: "They keep your records honest when a client gets a refund or a discount after invoicing.",
  },
  financialYear: {
    formal: "Financial year",
    plain: "Your accounting year",
    meaning: "The 12 months your accounts cover. It doesn't have to match the calendar year.",
    why: "Your tax and filing deadlines are all counted from when it ends.",
  },
  yearEnd: {
    short: "End of year",
    formal: "Year end",
    plain: "End of your accounting year",
    meaning: "The last day of your financial year, and the work of closing the books for it.",
    why: "Your accounts and tax return are prepared from the books as they stand at this date.",
  },
  capitalAllowances: {
    formal: "Capital allowances",
    plain: "Tax relief on equipment",
    meaning: "Taking the cost of things you keep and use, such as a laptop or van, off your profit for tax.",
    why: "It lowers the tax you pay when you buy equipment for the business.",
  },
  writeOff: {
    formal: "Write off",
    plain: "Give up on",
    meaning: "Accepting that an invoice won't be paid and removing it from money owed to you.",
    why: "It stops you counting, and paying tax on, money you'll never receive.",
  },
  pipeline: {
    formal: "Pipeline",
    plain: "Work coming up",
    meaning: "Quotes and orders that are likely to turn into invoices.",
    why: "It shows roughly what income to expect in the coming months.",
  },
  outstanding: {
    formal: "Outstanding",
    plain: "Still to be paid",
    meaning: "Invoices that have been sent but not paid in full.",
    why: "It's money you're waiting for.",
  },
  taxCode: {
    formal: "Tax code",
    plain: "VAT type",
    meaning: "Which VAT treatment applies to an item, such as standard rate, zero rate or exempt.",
    why: "It decides where the item appears on your VAT return.",
  },
  ledger: {
    formal: "Ledger",
    plain: "Record of every entry",
    meaning: "The full list of entries behind your accounts.",
    why: "Your accountant uses it to check how each figure was built.",
  },
  forecast: {
    short: "Cash ahead",
    formal: "Cash forecast",
    plain: "Cash in the coming weeks",
    meaning: "An estimate of your bank balance ahead, from invoices due and bills expected.",
    why: "It warns you early if money is going to run short.",
  },
} as const satisfies Record<string, PlainWord>;

export type PlainWordId = keyof typeof PLAIN_WORDS;

/** Lower-case the first letter for use mid-sentence, leaving acronyms such as VAT alone. */
export function lowerFirst(word: string): string {
  if (/^[A-Z]{2}/.test(word)) return word;
  return word.charAt(0).toLowerCase() + word.slice(1);
}

export function plainWord(id: PlainWordId): PlainWord {
  return PLAIN_WORDS[id];
}

/** Entries for the Help glossary, in alphabetical order of the formal word. */
export function glossaryEntries(): Array<PlainWord & { id: PlainWordId }> {
  return (Object.keys(PLAIN_WORDS) as PlainWordId[])
    .map((id): PlainWord & { id: PlainWordId } => ({ id, ...PLAIN_WORDS[id] }))
    .filter((entry) => !entry.pluralOf)
    .sort((a, b) => a.formal.localeCompare(b.formal, "en-GB"));
}
