/**
 * "Explain my month": the figures behind a month's summary, the summary in
 * fixed words, and the check on wording from the AI. The AI is given the
 * sentences with a named placeholder where each figure goes, never the
 * figures, and the code puts the figures in.
 */

/** The figures a summary is written from. Amounts in pence. */
export type MonthFigures = {
  /** "2026-11". */
  month: string;
  monthName: string;
  previousMonthName: string;
  /** Invoiced (less credit notes) and other income, before VAT, by invoice date. */
  inPence: number;
  /** Costs, before VAT, including write-offs and exchange losses. */
  outPence: number;
  /** In less out: the Reports page's profit for the month. */
  profitPence: number;
  previousProfitPence: number;
  /** Owed on invoices now, including VAT. */
  outstandingPence: number;
  outstandingCount: number;
  overduePence: number;
  /** The biggest kind of cost in the month. */
  topCost: { category: string; pence: number } | null;
  /** The next deadline in the coming 30 days, if any. */
  nextDeadline: { label: string; dueDate: string } | null;
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "November" for "2026-11". */
export function monthName(month: string): string {
  return MONTHS[Number(month.slice(5, 7)) - 1]!;
}

/** The month before, as "2026-10". */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** First and last day of a month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** Whole pounds, as people say them: "£8,400". */
export function pounds(pence: number): string {
  return `£${Math.round(Math.abs(pence) / 100).toLocaleString("en-GB")}`;
}

/** Pence to whole pounds, rounded as {@link pounds} writes them, keeping the sign. */
function wholePounds(pence: number): number {
  return Math.sign(pence) * Math.round(Math.abs(pence) / 100);
}

function dayMonth(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${monthName(iso.slice(0, 7))}`;
}

/** Whether there's anything to say: money in or out, or invoices unpaid. */
export function hasActivity(f: MonthFigures): boolean {
  return f.inPence !== 0 || f.outPence !== 0 || f.outstandingPence !== 0;
}

/**
 * The summary's sentences before the last one, with a placeholder such as
 * {money_in} where each figure goes, and the figure for each placeholder.
 */
export type SummaryDraft = { sentences: string[]; values: Record<string, string> };

export function summaryDraft(f: MonthFigures): SummaryDraft {
  const values: Record<string, string> = {};
  const out: string[] = [];
  values.money_in = pounds(f.inPence);
  values.money_out = pounds(f.outPence);
  if (f.profitPence >= 0) {
    values.profit = pounds(f.profitPence);
    out.push(`In ${f.monthName} you earned {money_in} and spent {money_out}, so you made {profit}.`);
  } else {
    values.loss = pounds(f.profitPence);
    out.push(`In ${f.monthName} you earned {money_in} and spent {money_out}, so you spent {loss} more than you earned.`);
  }
  // From the profits as each month's summary shows them, in whole pounds, so
  // the change always matches the two figures people can see.
  const change = (wholePounds(f.profitPence) - wholePounds(f.previousProfitPence)) * 100;
  if (change === 0) {
    out.push(`That's about the same as ${f.previousMonthName}.`);
  } else if (change > 0) {
    values.better_by = pounds(change);
    out.push(`That's {better_by} better than ${f.previousMonthName}.`);
  } else {
    values.worse_by = pounds(change);
    out.push(`That's {worse_by} worse than ${f.previousMonthName}.`);
  }
  if (f.topCost && f.topCost.pence > 0) {
    values.biggest_cost = pounds(f.topCost.pence);
    out.push(`Your biggest cost was ${f.topCost.category.toLowerCase()}, at {biggest_cost}.`);
  }
  if (f.outstandingCount > 0) {
    values.owed_to_you = pounds(f.outstandingPence);
    values.unpaid_invoices = f.outstandingCount === 1 ? "1 invoice" : `${f.outstandingCount} invoices`;
    if (f.overduePence > 0) {
      values.late = pounds(f.overduePence);
      out.push("Clients still owe you {owed_to_you} on {unpaid_invoices}, and {late} of it is late.");
    } else {
      out.push("Clients still owe you {owed_to_you} on {unpaid_invoices}, none of it late.");
    }
  } else {
    out.push("Nobody owes you anything right now.");
  }
  return { sentences: out, values };
}

const PLACEHOLDER = /\{[a-z_]+\}/g;

function placeholdersIn(text: string): string[] {
  return text.match(PLACEHOLDER) ?? [];
}

/** Put the figures in place of the placeholders. */
function fillIn(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (p) => values[p.slice(1, -1)] ?? p);
}

/** The summary's sentences before the last one, in fixed words. */
export function summarySentences(f: MonthFigures): string[] {
  const draft = summaryDraft(f);
  return draft.sentences.map((s) => fillIn(s, draft.values));
}

/** The one thing to do next, always the last sentence. */
export function nextStep(f: MonthFigures): string {
  if (f.overduePence > 0) return `Next: chase the ${pounds(f.overduePence)} that's late.`;
  if (f.nextDeadline) return `Next: ${f.nextDeadline.label} is due on ${dayMonth(f.nextDeadline.dueDate)}.`;
  return "Next: nothing is urgent, so it's a good time to check your bank payments are matched.";
}

/** The whole summary in fixed words. */
export function templateSummary(f: MonthFigures): string {
  return [...summarySentences(f), nextStep(f)].join(" ");
}

/** Every number written in a text, with its £ sign if it has one: "£8,400", "3". */
export function numbersIn(text: string): string[] {
  return text.match(/£?\d[\d,]*(?:\.\d+)?/g)?.map((n) => n.replace(/[.,]$/, "")) ?? [];
}

/**
 * The AI's wording with the figures put in, or null when it can't be trusted:
 * it must use every placeholder from the draft once, in the same order, and
 * write no number, £ sign or other placeholder itself. Keeping the order
 * means a figure can't move to another one's place, so money in can't be
 * called money out.
 */
export function fillAiWording(text: string, draft: SummaryDraft): string | null {
  const expected = placeholdersIn(draft.sentences.join(" "));
  const used = placeholdersIn(text);
  if (used.length !== expected.length || used.some((p, i) => p !== expected[i])) return null;
  if (/[\d£{}]/.test(text.replace(PLACEHOLDER, ""))) return null;
  return fillIn(text, draft.values);
}
