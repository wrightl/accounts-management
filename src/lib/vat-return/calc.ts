/**
 * The nine-box VAT return (roadmap item 18, PR 2), worked out from the tax
 * code on every sales line and expense. Pure: the loader in queries.ts reads
 * the period's documents and passes them in.
 *
 * Standard accounting only (invoice basis): sales by invoice and credit note
 * issue date, purchases by expense date, as the VAT summary already counts
 * them. Cash accounting and the Flat Rate Scheme come with item 20.
 *
 * How each tax code reaches the boxes (HMRC VAT Notice 700/12):
 *
 * Sales (invoices add, credit notes subtract)
 *   Box 1  the VAT charged on every line
 *   Box 6  the net value of every line, including zero rated, exempt,
 *          reverse charge, exports, NI goods to the EU and outside the scope
 *          lines (Alfa's "outside the scope" sales code is for services to
 *          overseas businesses, which HMRC asks for in Box 6)
 *   Box 8  the net value of goods sent from Northern Ireland to the EU
 *
 * Purchases (expenses)
 *   Box 4  the VAT on the expense
 *   Box 7  the net value, except outside the scope items such as wages
 *   Reverse charge and postponed import VAT: the supplier charges no VAT, so
 *          the business accounts for it itself. Alfa takes it at the standard
 *          rate on the net value and puts it in both Box 1 and Box 4, so the
 *          VAT due doesn't change. A reverse charge purchase is treated as a
 *          service bought from abroad, whose value HMRC asks for in Box 6 as
 *          well as Box 7 (domestic reverse charge for construction leaves it
 *          out of Box 6: the review screen should say so).
 *
 * Boxes 2 and 9 (EU acquisitions, Northern Ireland only) are always 0.
 * Boxes 1 to 5 are in pence; HMRC takes pounds and pence. Boxes 6 to 9 are
 * whole pounds, with the pence dropped.
 */
import { lineNetPence, lineVatPence } from "@/lib/money";
import { STANDARD_RATE, type TaxCode } from "@/lib/tax-codes";

export interface VatLineInput {
  taxCode: TaxCode;
  quantity: number;
  /** In the document's currency (minor units). */
  unitPricePence: number;
  vatRate: number;
  discountPercent: number;
  needsReview: boolean;
}

/** An issued invoice or credit note, with its sterling totals. */
export interface VatDocumentInput {
  kind: "invoice" | "credit_note";
  id: string;
  number: string;
  date: string;
  netPence: number;
  vatPence: number;
  lines: VatLineInput[];
}

export interface VatExpenseInput {
  id: string;
  description: string;
  date: string;
  /** Sterling, VAT inclusive. */
  amountPence: number;
  vatPence: number;
  taxCode: TaxCode;
  needsReview: boolean;
}

export type VatBox = 1 | 4 | 6 | 7 | 8;

/** One document's part in the return, for drill-down from each box. Signed: credit notes are negative. */
export interface VatContribution {
  kind: "invoice" | "credit_note" | "expense";
  id: string;
  reference: string;
  date: string;
  taxCode: TaxCode;
  netPence: number;
  vatPence: number;
  /** VAT Alfa accounts for itself (reverse charge, postponed import VAT); in Box 1 and Box 4. */
  selfAccountedVatPence: number;
  boxes: VatBox[];
  needsReview: boolean;
}

export type VatReturnWarning =
  | { code: "needs_review"; count: number }
  | { code: "self_accounted_vat"; count: number }
  | { code: "no_lines"; count: number };

/** The nine boxes as HMRC's API names them. Boxes 1 to 5 in pence, 6 to 9 in whole pounds. */
export interface VatBoxes {
  vatDueSales: number;
  vatDueAcquisitions: number;
  totalVatDue: number;
  vatReclaimedCurrPeriod: number;
  /** Always positive: whether it is owed or repaid is the sign of {@link VatReturn.netVatPence}. */
  netVatDue: number;
  totalValueSalesExVAT: number;
  totalValuePurchasesExVAT: number;
  totalValueGoodsSuppliedExVAT: number;
  totalAcquisitionsExVAT: number;
}

export interface VatReturn {
  boxes: VatBoxes;
  /** Box 3 less Box 4: positive to pay HMRC, negative for a repayment. */
  netVatPence: number;
  /** Boxes 6 to 9 before the pence are dropped, for the review screen. */
  valuesPence: { box6: number; box7: number; box8: number; box9: number };
  contributions: VatContribution[];
  warnings: VatReturnWarning[];
}

const SALES_BOX6: ReadonlySet<TaxCode> = new Set<TaxCode>([
  "standard",
  "reduced",
  "zero_rated",
  "exempt",
  "outside_scope",
  "reverse_charge",
  "export",
  "eu_supply",
  "postponed_import",
]);

const SELF_ACCOUNTED: ReadonlySet<TaxCode> = new Set<TaxCode>(["reverse_charge", "postponed_import"]);

/**
 * Split `total` across parts in proportion to `weights`, so the parts add up
 * to `total` exactly. Rounding is fixed on the part with the largest weight;
 * with no weight at all, everything goes to the first part.
 */
export function allocate(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  let largest = 0;
  for (let i = 1; i < weights.length; i++) {
    if (Math.abs(weights[i]!) > Math.abs(weights[largest]!)) largest = i;
  }
  if (sum === 0) return weights.map((_, i) => (i === largest ? total : 0));
  const parts = weights.map((w) => Math.round((total * w) / sum));
  parts[largest]! += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

/** Pence to whole pounds for Boxes 6 to 9, dropping the pence (towards zero). */
export function wholePounds(pence: number): number {
  return Math.trunc(pence / 100);
}

interface CodeGroup {
  taxCode: TaxCode;
  netMinor: number;
  vatMinor: number;
  needsReview: boolean;
}

function groupLines(lines: VatLineInput[]): CodeGroup[] {
  const groups = new Map<TaxCode, CodeGroup>();
  for (const line of lines) {
    const item = {
      quantity: line.quantity,
      unitPricePence: line.unitPricePence,
      vatRate: line.vatRate,
      discountPercent: line.discountPercent,
    };
    const g = groups.get(line.taxCode) ?? { taxCode: line.taxCode, netMinor: 0, vatMinor: 0, needsReview: false };
    g.netMinor += lineNetPence(item);
    g.vatMinor += lineVatPence(item);
    g.needsReview ||= line.needsReview;
    groups.set(line.taxCode, g);
  }
  return [...groups.values()];
}

export function computeVatReturn(input: {
  documents: VatDocumentInput[];
  expenses: VatExpenseInput[];
}): VatReturn {
  const contributions: VatContribution[] = [];
  let box1 = 0;
  let box4 = 0;
  let box6 = 0;
  let box7 = 0;
  let box8 = 0;
  let needsReview = 0;
  let selfAccounted = 0;
  let noLines = 0;

  for (const doc of input.documents) {
    const sign = doc.kind === "credit_note" ? -1 : 1;
    let groups = groupLines(doc.lines);
    if (groups.length === 0) {
      // Imported totals with no lines: VAT means standard rate, none means zero rated.
      noLines++;
      groups = [
        {
          taxCode: doc.vatPence !== 0 ? "standard" : "zero_rated",
          netMinor: doc.netPence,
          vatMinor: doc.vatPence,
          needsReview: true,
        },
      ];
    }
    // Lines are priced in the document's currency; the sterling totals are split
    // between the tax codes in proportion, so the return adds up to the books.
    const nets = allocate(doc.netPence, groups.map((g) => g.netMinor));
    const vats = allocate(doc.vatPence, groups.map((g) => g.vatMinor));
    groups.forEach((g, i) => {
      const net = sign * nets[i]!;
      const vat = sign * vats[i]!;
      const boxes: VatBox[] = [1];
      box1 += vat;
      if (SALES_BOX6.has(g.taxCode)) {
        box6 += net;
        boxes.push(6);
      }
      if (g.taxCode === "eu_supply") {
        box8 += net;
        boxes.push(8);
      }
      if (g.needsReview) needsReview++;
      contributions.push({
        kind: doc.kind,
        id: doc.id,
        reference: doc.number,
        date: doc.date,
        taxCode: g.taxCode,
        netPence: net,
        vatPence: vat,
        selfAccountedVatPence: 0,
        boxes,
        needsReview: g.needsReview,
      });
    });
  }

  for (const e of input.expenses) {
    const net = e.amountPence - e.vatPence;
    const boxes: VatBox[] = [4];
    box4 += e.vatPence;
    let own = 0;
    if (SELF_ACCOUNTED.has(e.taxCode)) {
      own = Math.round((net * STANDARD_RATE) / 100);
      box1 += own;
      box4 += own;
      boxes.unshift(1);
      selfAccounted++;
    }
    if (e.taxCode === "reverse_charge") {
      box6 += net;
      boxes.push(6);
    }
    if (e.taxCode !== "outside_scope") {
      box7 += net;
      boxes.push(7);
    }
    if (e.needsReview) needsReview++;
    contributions.push({
      kind: "expense",
      id: e.id,
      reference: e.description,
      date: e.date,
      taxCode: e.taxCode,
      netPence: net,
      vatPence: e.vatPence,
      selfAccountedVatPence: own,
      boxes,
      needsReview: e.needsReview,
    });
  }

  const box2 = 0;
  const box3 = box1 + box2;
  const netVatPence = box3 - box4;
  const warnings: VatReturnWarning[] = [];
  if (needsReview) warnings.push({ code: "needs_review", count: needsReview });
  if (selfAccounted) warnings.push({ code: "self_accounted_vat", count: selfAccounted });
  if (noLines) warnings.push({ code: "no_lines", count: noLines });

  return {
    boxes: {
      vatDueSales: box1,
      vatDueAcquisitions: box2,
      totalVatDue: box3,
      vatReclaimedCurrPeriod: box4,
      netVatDue: Math.abs(netVatPence),
      totalValueSalesExVAT: wholePounds(box6),
      totalValuePurchasesExVAT: wholePounds(box7),
      totalValueGoodsSuppliedExVAT: wholePounds(box8),
      totalAcquisitionsExVAT: 0,
    },
    netVatPence,
    valuesPence: { box6, box7, box8, box9: 0 },
    contributions,
    warnings,
  };
}

/**
 * The body HMRC's "submit VAT return" API takes, from the boxes: pounds and
 * pence for Boxes 1 to 5, whole pounds for 6 to 9. `finalised` is set when
 * the person makes the declaration (PR 4).
 */
export function hmrcVatReturnBody(periodKey: string, boxes: VatBoxes, finalised: boolean) {
  const pounds = (pence: number) => Math.round(pence) / 100;
  return {
    periodKey,
    vatDueSales: pounds(boxes.vatDueSales),
    vatDueAcquisitions: pounds(boxes.vatDueAcquisitions),
    totalVatDue: pounds(boxes.totalVatDue),
    vatReclaimedCurrPeriod: pounds(boxes.vatReclaimedCurrPeriod),
    netVatDue: pounds(boxes.netVatDue),
    totalValueSalesExVAT: boxes.totalValueSalesExVAT,
    totalValuePurchasesExVAT: boxes.totalValuePurchasesExVAT,
    totalValueGoodsSuppliedExVAT: boxes.totalValueGoodsSuppliedExVAT,
    totalAcquisitionsExVAT: boxes.totalAcquisitionsExVAT,
    finalised,
  };
}
