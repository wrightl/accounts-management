/**
 * The figures Alfa shows from HMRC's Self Assessment tax calculation (roadmap
 * item 19, PR 4), picked out of HMRC's much larger response. Pounds become
 * pence. No queries.
 */

export interface CalculationSummary {
  calculationId: string;
  taxYear: string;
  calculationType: string | null;
  calculatedAt: string | null;
  periodTo: string | null;
  /** Income Tax and National Insurance due for the year on the figures HMRC has. */
  totalDuePence: number | null;
  incomeTaxDuePence: number | null;
  class4Pence: number | null;
  class2Pence: number | null;
  /** Taxable profit from the self-employment(s), summed. */
  taxableProfitPence: number | null;
  /** HMRC's own projection to the end of the year, when it gives one. */
  endOfYear: { estimatedIncomePence: number | null; taxAndNicsPence: number | null } | null;
  errors: string[];
  warnings: string[];
}

const pence = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : null);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function summariseCalculation(body: unknown): CalculationSummary | null {
  const root = obj(body);
  const metadata = obj(root.metadata);
  const calculationId = text(metadata.calculationId);
  const taxYear = text(metadata.taxYear);
  if (!calculationId || !taxYear) return null;
  const calculation = obj(root.calculation);
  const taxCalculation = obj(calculation.taxCalculation);
  const nics = obj(taxCalculation.nics);
  const selfEmployment = arr(calculation.businessProfitAndLoss)
    .map(obj)
    .filter((b) => b.incomeSourceType === "self-employment" || b.incomeSourceType === "01");
  const profits = selfEmployment.map((b) => pence(b.taxableProfit)).filter((p): p is number => p !== null);
  const eoy = calculation.endOfYearEstimate ? obj(calculation.endOfYearEstimate) : null;
  const messages = obj(root.messages);
  const texts = (list: unknown) =>
    arr(list)
      .map((m) => text(obj(m).text))
      .filter((t): t is string => Boolean(t));
  return {
    calculationId,
    taxYear,
    calculationType: text(metadata.calculationType),
    calculatedAt: text(metadata.calculationTimestamp),
    periodTo: text(metadata.periodTo),
    totalDuePence: pence(taxCalculation.totalIncomeTaxAndNicsDue),
    incomeTaxDuePence: pence(obj(taxCalculation.incomeTax).totalIncomeTaxDue),
    class4Pence: pence(obj(nics.class4Nics).totalAmount),
    class2Pence: pence(obj(nics.class2Nics).amount),
    taxableProfitPence: profits.length ? profits.reduce((a, b) => a + b, 0) : null,
    endOfYear: eoy
      ? { estimatedIncomePence: pence(eoy.totalEstimatedIncome), taxAndNicsPence: pence(eoy.incomeTaxNicAmount) }
      : null,
    errors: texts(messages.errors),
    warnings: texts(messages.warnings),
  };
}
