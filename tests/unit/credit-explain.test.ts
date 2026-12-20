import { describe, expect, it } from "vitest";
import {
  creditExplainLabel,
  parseCreditExplainInput,
} from "@/lib/bank/credit-explain";

describe("parseCreditExplainInput", () => {
  it("requires the cost a refund is for", () => {
    const result = parseCreditExplainInput({ matchType: "other_income", incomeCategory: "Refund" }, "Refund");
    expect(result).toEqual({ ok: false, error: "Choose which cost this refunds" });
  });

  it("keeps a refund's cost in the catalogue spelling", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Refund", refundCategory: "travel" },
      "Refund",
    );
    expect(result.ok && result.value.refundCategory).toBe("Travel");
  });

  it("refuses a refund of a flat-rate claim or a bank-only category", () => {
    for (const refundCategory of ["Mileage", "Use of home", "Tax payments", "Lunch"]) {
      const result = parseCreditExplainInput(
        { matchType: "other_income", incomeCategory: "Refund", refundCategory },
        "Refund",
      );
      expect(result.ok).toBe(false);
    }
  });

  it("ignores a cost given with other income that isn't a refund", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Grant", refundCategory: "Travel" },
      "Grant",
    );
    expect(result.ok && result.value.refundCategory).toBeNull();
  });

  it("accepts other income with a built-in category", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Interest" },
      "Interest",
    );
    expect(result).toEqual({
      ok: true,
      value: {
        matchType: "other_income",
        incomeCategory: "Interest",
        refundCategory: null,
        note: null,
      },
    });
  });

  it("requires a note when category is Other", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Other" },
      "Other",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/note/i);
    }
  });

  it("accepts Other with a note", () => {
    const result = parseCreditExplainInput(
      {
        matchType: "other_income",
        incomeCategory: "Other",
        note: "Misc cash job",
      },
      "Other",
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.note).toBe("Misc cash job");
    }
  });

  it("rejects other income without a resolved category", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Unknown" },
      null,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/category/i);
    }
  });

  it("accepts a custom resolved category without a note", () => {
    const result = parseCreditExplainInput(
      { matchType: "other_income", incomeCategory: "Affiliate" },
      "Affiliate",
    );
    expect(result).toEqual({
      ok: true,
      value: {
        matchType: "other_income",
        incomeCategory: "Affiliate",
        refundCategory: null,
        note: null,
      },
    });
  });

  it("accepts transfer and tax_or_loan without a category", () => {
    expect(
      parseCreditExplainInput({ matchType: "transfer", note: "from personal" }, null),
    ).toEqual({
      ok: true,
      value: {
        matchType: "transfer",
        incomeCategory: null,
        refundCategory: null,
        note: "from personal",
      },
    });
    expect(parseCreditExplainInput({ matchType: "tax_or_loan" }, null)).toEqual({
      ok: true,
      value: {
        matchType: "tax_or_loan",
        incomeCategory: null,
        refundCategory: null,
        note: null,
      },
    });
  });
});

describe("creditExplainLabel", () => {
  it("names the cost a sorted refund reduces", () => {
    expect(
      creditExplainLabel({ matchType: "other_income", incomeCategory: "Refund", refundCategory: "Travel" }),
    ).toBe("Refund of Travel");
  });

  it("labels other income with category and optional note", () => {
    expect(
      creditExplainLabel({
        matchType: "other_income",
        incomeCategory: "Interest",
      }),
    ).toBe("Other income · Interest");
    expect(
      creditExplainLabel({
        matchType: "other_income",
        incomeCategory: "Grant",
        note: "Innovate UK",
      }),
    ).toBe("Other income · Grant: Innovate UK");
  });

  it("labels transfer and tax_or_loan", () => {
    expect(creditExplainLabel({ matchType: "transfer" })).toBe("Transfer");
    expect(
      creditExplainLabel({ matchType: "tax_or_loan", note: "VAT refund" }),
    ).toBe("Tax or loan: VAT refund");
  });
});
