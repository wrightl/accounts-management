/**
 * What the VAT return review screen shows about a worked-out return (roadmap
 * item 18, PR 3): HMRC's box wording, which documents make up each box, and
 * what stops the return being prepared. Pure, so the rules are tested apart
 * from the page.
 */
import type { VatBox, VatBoxes, VatContribution, VatReturn } from "@/lib/vat-return/calc";
import { correctionBlocker } from "@/lib/vat-return/corrections";

export interface BoxRow {
  box: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  key: keyof VatBoxes;
  /** HMRC's wording for the box. */
  label: string;
  /** Pence for Boxes 1 to 5, whole pounds for 6 to 9. */
  value: number;
  unit: "pence" | "pounds";
  /** Boxes that are a sum of others, or always 0, have nothing to open. */
  drillable: boolean;
}

export const BOX_LABELS: Record<BoxRow["box"], string> = {
  1: "VAT due on sales and other outputs",
  2: "VAT due on acquisitions of goods made in Northern Ireland from EU member states",
  3: "Total VAT due (Box 1 plus Box 2)",
  4: "VAT reclaimed on purchases and other inputs, including acquisitions in Northern Ireland from EU member states",
  5: "Net VAT to pay to HMRC or reclaim",
  6: "Total value of sales and all other outputs, excluding VAT",
  7: "Total value of purchases and all other inputs, excluding VAT",
  8: "Total value of dispatches of goods and related costs, excluding VAT, from Northern Ireland to EU member states",
  9: "Total value of acquisitions of goods and related costs, excluding VAT, made in Northern Ireland from EU member states",
};

const KEYS: Array<[BoxRow["box"], keyof VatBoxes]> = [
  [1, "vatDueSales"],
  [2, "vatDueAcquisitions"],
  [3, "totalVatDue"],
  [4, "vatReclaimedCurrPeriod"],
  [5, "netVatDue"],
  [6, "totalValueSalesExVAT"],
  [7, "totalValuePurchasesExVAT"],
  [8, "totalValueGoodsSuppliedExVAT"],
  [9, "totalAcquisitionsExVAT"],
];

const DRILLABLE = new Set<number>([1, 4, 6, 7, 8]);

export function boxRows(boxes: VatBoxes): BoxRow[] {
  return KEYS.map(([box, key]) => ({
    box,
    key,
    label: BOX_LABELS[box],
    value: boxes[key],
    unit: box <= 5 ? "pence" : "pounds",
    drillable: DRILLABLE.has(box),
  }));
}

/** One document's part in a box, with the amount that box counts. */
export interface BoxItem {
  contribution: VatContribution;
  /** In pence: VAT for Boxes 1 and 4, net value for 6, 7 and 8. */
  amountPence: number;
  /** Box 1 and Box 4 VAT that Alfa accounts for itself (reverse charge, postponed import VAT). */
  selfAccounted: boolean;
}

/** The documents behind one box, largest first. */
export function boxItems(contributions: VatContribution[], box: VatBox): BoxItem[] {
  const items: BoxItem[] = [];
  for (const c of contributions) {
    if (!c.boxes.includes(box)) continue;
    const isExpense = c.kind === "expense";
    let amountPence: number;
    if (box === 1) amountPence = isExpense ? c.selfAccountedVatPence : c.vatPence;
    else if (box === 4) amountPence = c.vatPence + c.selfAccountedVatPence;
    else amountPence = c.netPence;
    if (amountPence === 0 && box !== 6 && box !== 7) continue;
    items.push({ contribution: c, amountPence, selfAccounted: (box === 1 || box === 4) && c.selfAccountedVatPence !== 0 });
  }
  return items.sort((a, b) => Math.abs(b.amountPence) - Math.abs(a.amountPence));
}

/** Documents whose tax code someone should check before the return goes to HMRC. */
export function itemsNeedingReview(contributions: VatContribution[]): VatContribution[] {
  const seen = new Set<string>();
  return contributions.filter((c) => {
    if (!c.needsReview) return false;
    const key = `${c.kind}:${c.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Reasons the return can't be prepared yet; empty when it can. A return
 * carrying corrections (PR 6) is also stopped when they are over HMRC's limit.
 */
export function vatReturnBlockers(
  r: Pick<VatReturn, "contributions"> & { correctionPence?: number; boxes?: VatBoxes },
): string[] {
  const blockers: string[] = [];
  const review = itemsNeedingReview(r.contributions).length;
  if (review) {
    blockers.push(
      review === 1
        ? "1 document has a tax code to check before the return can be prepared."
        : `${review} documents have tax codes to check before the return can be prepared.`,
    );
  }
  const overLimit =
    r.correctionPence && r.boxes ? correctionBlocker(r.correctionPence, r.boxes.totalValueSalesExVAT) : null;
  if (overLimit) blockers.push(overLimit);
  return blockers;
}

/** Boxes whose figure has changed since the return was prepared. */
export function changedBoxes(prepared: Record<string, number>, current: VatBoxes): BoxRow["box"][] {
  return KEYS.filter(([, key]) => prepared[key] !== current[key]).map(([box]) => box);
}

/** Where each kind of document opens in Alfa. */
export function contributionHref(c: Pick<VatContribution, "kind" | "id">): string {
  if (c.kind === "invoice") return `/invoices/${c.id}`;
  if (c.kind === "credit_note") return `/credit-notes/${c.id}`;
  return `/expenses/${c.id}`;
}
