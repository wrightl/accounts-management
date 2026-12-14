/**
 * A sample Starling statement for a demo company, to try the bank import
 * with: invoice payments to match, a payment short by a bank fee, card
 * payments to suppliers with a category history, the pending Copper Kettle
 * receipt, one payment nobody can explain yet, and two rows the company
 * already has, so the import shows duplicates being skipped.
 *
 * Pure: the route reads the company's books and passes them in.
 */
import { csvCell } from "@/lib/csv/write";
import { StarlingCsvAdapter } from "@/lib/bank/starling-csv";
import { addDays, previousWorkday } from "@/lib/demo/calendar";
import { createRandom } from "@/lib/demo/random";
import type { DemoProfile } from "@/lib/demo/story";

export const STARLING_HEADERS = [
  "Date",
  "Counter Party",
  "Reference",
  "Type",
  "Amount (GBP)",
  "Balance (GBP)",
] as const;

export type StarlingRow = Record<(typeof STARLING_HEADERS)[number], string>;

/** The supplier of the receipt the demo leaves waiting for review. */
export const PENDING_RECEIPT_SUPPLIER = "The Copper Kettle";
export const PENDING_RECEIPT_PENCE = 6_840;

/** How many rows of the file the company already has. */
export const SAMPLE_DUPLICATE_ROWS = 2;

export interface SampleStatementInput {
  companyId: string;
  /** Today, YYYY-MM-DD. */
  today: string;
  profile: DemoProfile;
  /** Unpaid sterling invoices, with what is still owed. */
  openInvoices: Array<{ number: string; clientName: string; balancePence: number }>;
  /** The Starling account's balance now. */
  balancePence: number;
  /** Suppliers paid by card before and categorised, with a typical payment (positive pence). */
  suppliers: Array<{ counterparty: string; typicalPence: number }>;
  /** The Starling account's latest transactions, newest first. */
  recent: Array<{ externalId: string; raw: unknown }>;
  /**
   * Whether the bank already has the pending receipt's card payment. The demo
   * adds it when the card posted before today, and paying it twice would
   * leave a second payment the receipt can't explain.
   */
  pendingReceiptInBank?: boolean;
}

const UNFAMILIAR_PAYERS: ReadonlyArray<readonly [string, string]> = [
  ["R Okafor", "Thanks"],
  ["Lakeside Events Ltd", "Deposit"],
  ["M Hughes", "Refund"],
];

const BANK_FEES_PENCE = [800, 1_000, 1_250, 1_500];

function pounds(pence: number): string {
  return (pence / 100).toFixed(2);
}

/** DD/MM/YYYY, as Starling writes dates. */
function starlingDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** A Starling CSV from rows in file order. */
export function starlingCsv(rows: StarlingRow[]): string {
  const lines = [STARLING_HEADERS.join(","), ...rows.map((r) => STARLING_HEADERS.map((h) => csvCell(r[h])).join(","))];
  return lines.join("\n") + "\n";
}

/** YYYY-MM-DD from Starling's DD/MM/YYYY. */
function isoDate(starling: string): string {
  const [d, m, y] = starling.split("/");
  return `${y}-${m}-${d}`;
}

function asStarlingRow(raw: unknown): StarlingRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const row = {} as StarlingRow;
  for (const h of STARLING_HEADERS) {
    if (typeof r[h] !== "string") return null;
    row[h] = r[h];
  }
  return row;
}

/**
 * The latest rows that an import would skip: copied as they are, and only
 * where the import's id for the row is the one already stored. A row whose
 * id fell back to a numbered one (a repeat on the same day) would import again.
 */
function duplicateRows(recent: SampleStatementInput["recent"]): StarlingRow[] {
  const adapter = new StarlingCsvAdapter();
  const out: StarlingRow[] = [];
  for (const tx of recent) {
    if (out.length === SAMPLE_DUPLICATE_ROWS) break;
    const row = asStarlingRow(tx.raw);
    if (!row) continue;
    const parsed = adapter.parse(starlingCsv([row]));
    if (parsed.length === 1 && parsed[0]!.externalId === tx.externalId) out.push(row);
  }
  return out;
}

type NewRow = { date: string; counterparty: string; reference: string; type: string; amountPence: number };

/** The sample statement's rows, in file order. */
export function buildSampleStatementRows(input: SampleStatementInput): StarlingRow[] {
  const rng = createRandom(`${input.profile.seed}:bank-sample:${input.companyId}:${input.today}`);
  const today = input.today;
  const yesterday = previousWorkday(addDays(today, -1));
  const scale = input.profile.revenueScale;
  const fresh: NewRow[] = [];

  // Invoices to pay: shuffled, so the file isn't always the oldest ones.
  const invoices = [...input.openInvoices]
    .filter((i) => i.balancePence > 0)
    .sort((a, b) => a.number.localeCompare(b.number));
  for (let i = invoices.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [invoices[i], invoices[j]] = [invoices[j]!, invoices[i]!];
  }
  const balances = new Set(invoices.map((i) => i.balancePence));

  invoices.slice(0, 2).forEach((inv, n) => {
    fresh.push({
      date: n === 0 ? yesterday : today,
      counterparty: inv.clientName,
      reference: inv.number,
      type: "FASTER PAYMENT",
      amountPence: inv.balancePence,
    });
  });

  // Paid short by the bank's fee, so it can be written off as bank charges.
  const short = invoices.slice(2).find((i) => i.balancePence > 5_000);
  if (short) {
    const fee = BANK_FEES_PENCE.find((f) => !balances.has(short.balancePence - f)) ?? BANK_FEES_PENCE[0]!;
    fresh.push({
      date: today,
      counterparty: short.clientName,
      reference: short.number,
      type: "FASTER PAYMENT",
      amountPence: short.balancePence - fee,
    });
  }

  // Suppliers paid before, so a category is suggested from the history.
  const suppliers = input.suppliers
    .filter((s) => s.counterparty.trim().toLowerCase() !== PENDING_RECEIPT_SUPPLIER.toLowerCase())
    .slice(0, 8);
  const chosen: typeof suppliers = [];
  while (chosen.length < 3 && suppliers.length > 0) {
    chosen.push(suppliers.splice(rng.int(0, suppliers.length - 1), 1)[0]!);
  }
  chosen.forEach((s, n) => {
    const wobble = 1 + (rng.next() - 0.5) * 0.2;
    fresh.push({
      date: n % 2 === 0 ? yesterday : today,
      counterparty: s.counterparty,
      reference: s.counterparty.toUpperCase().slice(0, 18),
      type: "CARD PAYMENT",
      amountPence: -Math.max(100, Math.round(s.typicalPence * wobble)),
    });
  });

  // The card payment for the receipt waiting for review.
  if (!input.pendingReceiptInBank) {
    fresh.push({
      date: yesterday,
      counterparty: PENDING_RECEIPT_SUPPLIER,
      reference: PENDING_RECEIPT_SUPPLIER.toUpperCase().slice(0, 18),
      type: "CARD PAYMENT",
      amountPence: -PENDING_RECEIPT_PENCE,
    });
  }

  // Money in that matches nothing, so it needs explaining.
  const [payer, reference] = rng.pick(UNFAMILIAR_PAYERS);
  let unfamiliar = Math.round(rng.pence(150, 900, 500) * scale);
  while (balances.has(unfamiliar)) unfamiliar += 500;
  fresh.push({ date: today, counterparty: payer, reference, type: "FASTER PAYMENT", amountPence: unfamiliar });

  // In date order, the rows already in the bank first within a day. The
  // balance runs back from the closing one; it isn't part of the id an
  // import gives a row, so the copied rows are still skipped.
  const all: Array<NewRow & { copied?: StarlingRow }> = [
    ...duplicateRows(input.recent).map((row) => ({
      date: isoDate(row.Date),
      counterparty: row["Counter Party"],
      reference: row.Reference,
      type: row.Type,
      amountPence: Math.round(Number(row["Amount (GBP)"]) * 100),
      copied: row,
    })),
    ...fresh,
  ];
  all.sort((a, b) => a.date.localeCompare(b.date) || Number(!a.copied) - Number(!b.copied));
  let balance = input.balancePence + fresh.reduce((t, r) => t + r.amountPence, 0);
  const rows: StarlingRow[] = [];
  for (const r of [...all].reverse()) {
    rows.unshift(
      r.copied
        ? { ...r.copied, "Balance (GBP)": pounds(balance) }
        : {
            Date: starlingDate(r.date),
            "Counter Party": r.counterparty,
            Reference: r.reference,
            Type: r.type,
            "Amount (GBP)": pounds(r.amountPence),
            "Balance (GBP)": pounds(balance),
          },
    );
    balance -= r.amountPence;
  }
  return rows;
}

/** The sample statement as a Starling CSV. */
export function buildSampleStatementCsv(input: SampleStatementInput): string {
  return starlingCsv(buildSampleStatementRows(input));
}

export function sampleStatementFilename(today: string): string {
  return `starling-statement-sample-${today}.csv`;
}
