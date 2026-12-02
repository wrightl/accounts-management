import { taxYearStartYear } from "@/lib/income-tax/mtd";

/**
 * Alfa's own rough Income Tax and National Insurance on business profit
 * (roadmap item 19, PR 4), shown beside HMRC's calculation. England, Wales
 * and Northern Ireland rates on trading profit alone: no other income, no
 * Scottish bands, no reliefs. HMRC's calculation is the one that counts.
 */

interface Rates {
  personalAllowance: number;
  /** The allowance falls by £1 for every £2 of income over this. */
  taperFrom: number;
  basicRateLimit: number;
  additionalRateFrom: number;
  class4Lower: number;
  class4Upper: number;
  class4Main: number;
  class4Upper2: number;
}

/** In pence. Thresholds are frozen from 2021-22; Class 4 has been 6% since April 2024. */
const RATES: Rates = {
  personalAllowance: 1_257_000,
  taperFrom: 10_000_000,
  basicRateLimit: 3_770_000,
  additionalRateFrom: 12_514_000,
  class4Lower: 1_257_000,
  class4Upper: 5_027_000,
  class4Main: 0.06,
  class4Upper2: 0.02,
};

export interface IncomeTaxEstimate {
  taxYear: string;
  profitPence: number;
  personalAllowancePence: number;
  incomeTaxPence: number;
  class4Pence: number;
  totalPence: number;
}

/** The rates Alfa holds; null for tax years before 2024-25, which it doesn't estimate. */
function ratesFor(taxYear: string): Rates | null {
  return taxYearStartYear(taxYear) >= 2024 ? RATES : null;
}

export function estimateIncomeTax(profitPence: number, taxYear: string): IncomeTaxEstimate | null {
  const r = ratesFor(taxYear);
  if (!r) return null;
  const profit = Math.max(0, Math.round(profitPence));
  const allowance = Math.max(0, r.personalAllowance - Math.floor(Math.max(0, profit - r.taperFrom) / 2));
  const taxable = Math.max(0, profit - allowance);
  const basic = Math.min(taxable, r.basicRateLimit);
  // The 45% rate starts at a fixed income, whatever the allowance.
  const additional = Math.max(0, profit - r.additionalRateFrom);
  const higher = Math.max(0, taxable - basic - additional);
  const incomeTaxPence = Math.round(basic * 0.2 + higher * 0.4 + additional * 0.45);
  const class4Pence = Math.round(
    Math.max(0, Math.min(profit, r.class4Upper) - r.class4Lower) * r.class4Main +
      Math.max(0, profit - r.class4Upper) * r.class4Upper2,
  );
  return {
    taxYear,
    profitPence: profit,
    personalAllowancePence: allowance,
    incomeTaxPence,
    class4Pence,
    totalPence: incomeTaxPence + class4Pence,
  };
}
