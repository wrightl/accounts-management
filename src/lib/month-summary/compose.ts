/**
 * "Explain my month": the figures behind a month's summary, the summary in
 * fixed words, and the check that wording from the AI uses no number the
 * fixed words don't.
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

function dayMonth(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${monthName(iso.slice(0, 7))}`;
}

/** Whether there's anything to say: money in or out, or invoices unpaid. */
export function hasActivity(f: MonthFigures): boolean {
  return f.inPence !== 0 || f.outPence !== 0 || f.outstandingPence !== 0;
}

/** The summary's sentences before the last one, in fixed words. */
export function summarySentences(f: MonthFigures): string[] {
  const out: string[] = [];
  out.push(
    f.profitPence >= 0
      ? `In ${f.monthName} you earned ${pounds(f.inPence)} and spent ${pounds(f.outPence)}, so you made ${pounds(f.profitPence)}.`
      : `In ${f.monthName} you earned ${pounds(f.inPence)} and spent ${pounds(f.outPence)}, so you spent ${pounds(f.profitPence)} more than you earned.`,
  );
  const change = f.profitPence - f.previousProfitPence;
  if (pounds(change) === "£0") {
    out.push(`That's about the same as ${f.previousMonthName}.`);
  } else {
    out.push(`That's ${pounds(change)} ${change > 0 ? "better" : "worse"} than ${f.previousMonthName}.`);
  }
  if (f.topCost && f.topCost.pence > 0) {
    out.push(`Your biggest cost was ${f.topCost.category.toLowerCase()}, at ${pounds(f.topCost.pence)}.`);
  }
  if (f.outstandingCount > 0) {
    const invoices = f.outstandingCount === 1 ? "1 invoice" : `${f.outstandingCount} invoices`;
    out.push(
      f.overduePence > 0
        ? `Clients still owe you ${pounds(f.outstandingPence)} on ${invoices}, and ${pounds(f.overduePence)} of it is late.`
        : `Clients still owe you ${pounds(f.outstandingPence)} on ${invoices}, none of it late.`,
    );
  } else {
    out.push("Nobody owes you anything right now.");
  }
  return out;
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
 * Whether every number in `text` also appears in `source`, written the same
 * way, so wording from the AI can't add or change a figure.
 */
export function usesOnlyNumbersFrom(text: string, source: string): boolean {
  const allowed = new Set(numbersIn(source));
  return numbersIn(text).every((n) => allowed.has(n));
}
