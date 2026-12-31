import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, itsaCategoryMappings } from "@/db/schema";
import { EXPENSE_CATEGORIES } from "@/lib/expenses/categories";
import { isHmrcExpenseLine, UNCATEGORISED, type CategoryMapping } from "@/lib/income-tax/categories";
import type { ItsaPeriod } from "@/lib/income-tax/periods";
import { buildPeriodSummary, type PeriodSummary, type SummaryInput } from "@/lib/income-tax/summary";
import { formatExpenseRef } from "@/lib/references";
import { loadYearEndData } from "@/lib/year-end/data";
import { deriveFigures, refundCategoryOf } from "@/lib/year-end/figures";

/** The built-in income category for bank interest. */
const INTEREST_INCOME_CATEGORY = "Interest";

/** The business's saved category mappings. */
export async function getCategoryMappings(companyId: string): Promise<Map<string, CategoryMapping>> {
  const rows = await getDb()
    .select({
      category: itsaCategoryMappings.category,
      line: itsaCategoryMappings.line,
      disallowable: itsaCategoryMappings.disallowable,
    })
    .from(itsaCategoryMappings)
    .where(eq(itsaCategoryMappings.companyId, companyId));
  return new Map(
    rows.flatMap((r) => (isHmrcExpenseLine(r.line) ? [[r.category, { line: r.line, disallowable: r.disallowable }]] : [])),
  );
}

export type ItsaSummaryResult =
  | {
      ok: true;
      summary: PeriodSummary;
      basis: "cash" | "accruals";
      /** Bank interest left out: savings income for the tax return, not business income. */
      savingsInterestPence: number;
    }
  | { ok: false; reason: "no_basis" };

/**
 * The cumulative summary for a quarterly update period, from the same records
 * and accounting basis the year-end pack uses for that span.
 */
export async function getItsaPeriodSummary(
  companyId: string,
  period: Pick<ItsaPeriod, "periodStart" | "periodEnd">,
): Promise<ItsaSummaryResult> {
  const [company] = await getDb()
    .select({ accountingBasis: companies.accountingBasis })
    .from(companies)
    .where(and(eq(companies.id, companyId)))
    .limit(1);
  if (!company?.accountingBasis) return { ok: false, reason: "no_basis" };

  const [data, mappings] = await Promise.all([
    loadYearEndData(companyId, { from: period.periodStart, to: period.periodEnd }),
    getCategoryMappings(companyId),
  ]);
  const figures = deriveFigures(data);
  const basis = company.accountingBasis;

  const turnover: SummaryInput["turnover"] =
    basis === "cash"
      ? data.cashReceipts.map((r) => ({
          kind: "cash_receipt" as const,
          id: r.id,
          ref: r.documentNumber,
          date: r.date,
          label: r.kind === "refund" ? `Refund to ${r.clientName}` : `${r.clientName}, invoice ${r.invoiceNumber}`,
          pence: r.netPence,
        }))
      : [
          ...data.invoices.map((i) => ({
            kind: "invoice" as const,
            id: i.id,
            ref: i.number,
            date: i.issueDate,
            label: i.clientName,
            pence: i.netPence,
          })),
          ...data.creditNotes.map((c) => ({
            kind: "credit_note" as const,
            id: c.id,
            ref: c.number,
            date: c.issueDate,
            label: `${c.clientName}, against ${c.invoiceNumber}`,
            pence: -c.netPence,
          })),
        ];

  const label = (t: (typeof figures.otherIncome)[number]) =>
    t.counterparty ?? t.description ?? t.reference ?? "Bank credit";
  const incomeCategory = (t: (typeof figures.otherIncome)[number]) =>
    t.matches.find((m) => m.matchType === "other_income")?.incomeCategory?.trim() || "Other";
  // A sole trader's bank interest is savings income on the tax return, not business income.
  const isSavingsInterest = (t: (typeof figures.otherIncome)[number]) =>
    !data.isLimited && incomeCategory(t).toLowerCase() === INTEREST_INCOME_CATEGORY.toLowerCase();
  const income = figures.otherIncome.filter((t) => refundCategoryOf(t) === null);

  const summary = buildPeriodSummary({
    basis,
    fixedAssetThresholdPence: data.company.fixedAssetThresholdPence,
    turnover,
    otherIncome: income
      .filter((t) => !isSavingsInterest(t))
      .map((t) => ({
        id: t.id,
        date: t.bookedAt,
        label: label(t),
        category: incomeCategory(t),
        pence: t.amountPence,
      })),
    refunds: figures.otherIncome.flatMap((t) => {
      const category = refundCategoryOf(t);
      return category ? [{ id: t.id, date: t.bookedAt, label: label(t), category, pence: t.amountPence }] : [];
    }),
    expenses: figures.periodExpenses.map((e) => ({
      id: e.id,
      ref: figures.expenseRef.get(e.id) ?? formatExpenseRef(e.refNumber),
      date: e.spentAt,
      label: e.description,
      category: e.category,
      pence: figures.expenseNetPence(e),
    })),
    // Cash basis doesn't count money never received as an expense.
    writeOffs:
      basis === "cash"
        ? []
        : data.writeOffs.map((w) => ({
            id: w.id,
            kind: w.kind,
            date: w.writtenOffOn,
            label: `${w.clientName}, invoice ${w.invoiceNumber}`,
            pence: w.amountPence,
          })),
    mappings,
  });
  const savingsInterestPence = income.filter(isSavingsInterest).reduce((t, x) => t + x.amountPence, 0);
  return { ok: true, summary, basis, savingsInterestPence };
}

export interface MappingInput {
  category: string;
  line: string;
  disallowable: boolean;
}

/**
 * Save the business's choice for each category given, which also confirms a
 * default Alfa flags for checking. Only Alfa's expense categories (and "No
 * category") can be mapped, and only to HMRC's lines.
 */
export async function saveCategoryMappings(
  companyId: string,
  userId: string,
  entries: MappingInput[],
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const known = new Set<string>([...EXPENSE_CATEGORIES, UNCATEGORISED]);
  for (const e of entries) {
    if (!known.has(e.category)) return { ok: false, error: `Alfa has no expense category called ${e.category}.` };
    if (!isHmrcExpenseLine(e.line)) return { ok: false, error: "Choose one of HMRC's expense lines." };
  }
  // One row per category: if one is given twice, the last choice wins.
  entries = [...new Map(entries.map((e) => [e.category, e])).values()];
  if (entries.length === 0) return { ok: true, count: 0 };
  await getDb().transaction(async (tx) => {
    for (const e of entries) {
      await tx
        .insert(itsaCategoryMappings)
        .values({ companyId, category: e.category, line: e.line, disallowable: e.disallowable, updatedByUserId: userId })
        .onConflictDoUpdate({
          target: [itsaCategoryMappings.companyId, itsaCategoryMappings.category],
          set: { line: e.line, disallowable: e.disallowable, updatedByUserId: userId, updatedAt: new Date() },
        });
    }
  });
  return { ok: true, count: entries.length };
}
