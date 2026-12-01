import { describe, expect, it } from "vitest";
import {
  hmrcChargesPeriod,
  liabilityLabel,
  matchVatPaymentsToBank,
  outstandingLiabilities,
  poundsToPence,
  type StoredVatLiability,
} from "@/lib/vat-return/hmrc-account";

const debit = (id: string, bookedAt: string, amountPence: number) => ({ id, bookedAt, amountPence, description: id });

describe("matchVatPaymentsToBank", () => {
  it("pairs a payment with the bank debit of the same amount nearest its received date", () => {
    const [m] = matchVatPaymentsToBank(
      [{ id: "p1", amountPence: 123_456, receivedOn: "2026-11-07" }],
      [debit("far", "2026-11-03", -123_456), debit("near", "2026-11-06", -123_456), debit("other", "2026-11-07", -100)],
    );
    expect(m!.bankTransaction?.id).toBe("near");
  });

  it("leaves a payment unmatched outside the window or for a credit", () => {
    const matched = matchVatPaymentsToBank(
      [{ id: "p1", amountPence: 5_000, receivedOn: "2026-11-20" }],
      [debit("early", "2026-11-14", -5_000), debit("late", "2026-11-24", -5_000), debit("in", "2026-11-20", 5_000)],
    );
    expect(matched[0]!.bankTransaction).toBeNull();
  });

  it("uses each bank row once, so equal payments a quarter apart get their own", () => {
    const matched = matchVatPaymentsToBank(
      [
        { id: "aug", amountPence: 9_900, receivedOn: "2026-08-07" },
        { id: "nov", amountPence: 9_900, receivedOn: "2026-11-07" },
        { id: "extra", amountPence: 9_900, receivedOn: "2026-11-08" },
      ],
      [debit("b-aug", "2026-08-06", -9_900), debit("b-nov", "2026-11-06", -9_900)],
    );
    expect(matched.map((m) => m.bankTransaction?.id ?? null)).toEqual(["b-aug", "b-nov", null]);
  });

  it("skips payments HMRC gave no date for", () => {
    const [m] = matchVatPaymentsToBank(
      [{ id: "p1", amountPence: 100, receivedOn: null }],
      [debit("b", "2026-11-06", -100)],
    );
    expect(m!.bankTransaction).toBeNull();
  });
});

const liability = (over: Partial<StoredVatLiability>): StoredVatLiability => ({
  type: "VAT Return Debit Charge",
  periodStart: "2026-07-01",
  periodEnd: "2026-09-30",
  originalAmountPence: 10_000,
  outstandingAmountPence: 10_000,
  dueDate: "2026-11-07",
  ...over,
});

describe("liabilities", () => {
  it("converts HMRC's pounds to pence", () => {
    expect(poundsToPence(4638.72)).toBe(463_872);
    expect(poundsToPence(0.1 + 0.2)).toBe(30);
  });

  it("keeps only what is still owed, soonest first", () => {
    const owed = outstandingLiabilities([
      liability({ dueDate: "2026-11-07" }),
      liability({ dueDate: "2026-08-07", outstandingAmountPence: 0 }),
      liability({ dueDate: "2026-05-07", outstandingAmountPence: null }),
      liability({ dueDate: "2026-02-07", type: "VAT Default Interest" }),
    ]);
    expect(owed.map((l) => l.dueDate)).toEqual(["2026-02-07", "2026-11-07"]);
  });

  it("knows when HMRC has charged a quarter, even a day or two off Alfa's dates", () => {
    const charged = [liability({ periodStart: "2026-07-02", periodEnd: "2026-10-01" })];
    expect(hmrcChargesPeriod(charged, { start: "2026-07-01", end: "2026-09-30" })).toBe(true);
    expect(hmrcChargesPeriod(charged, { start: "2026-10-02", end: "2026-12-31" })).toBe(false);
    expect(hmrcChargesPeriod([liability({ periodStart: null, periodEnd: null })], { start: "2026-07-01", end: "2026-09-30" })).toBe(false);
  });

  it("names a return charge by its period and other charges by HMRC's name", () => {
    expect(liabilityLabel(liability({}), (d) => d)).toBe("VAT return for 2026-07-01 to 2026-09-30");
    expect(liabilityLabel(liability({ type: "VAT Default Interest", periodStart: null, periodEnd: null }), (d) => d)).toBe(
      "VAT Default Interest",
    );
  });
});
