import { describe, it, expect } from "vitest";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";
import {
  normalizeExpensePaymentFields,
  parseExpenseInput,
  resolveBillDates,
} from "@/lib/expenses/schema";

describe("parseExpenseInput", () => {
  it("returns fieldErrors for missing amount and status", () => {
    const result = parseExpenseInput({
      description: "Taxi",
      category: "",
      spentAt: "2026-01-15",
      amountPounds: "",
      status: "",
      billable: "",
      clientId: "",
      paidByUserId: "",
      useMileage: "",
      mileageMiles: "",
      mileageRatePence: "",
      vatRate: "0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe(FORM_FIELD_ERROR_SUMMARY);
    expect(result.fieldErrors.status).toBe("Select a status");
  });

  it("resolves mileage amount when useMileage is set", () => {
    const result = parseExpenseInput({
      description: "Client visit",
      category: "Travel",
      spentAt: "2026-01-15",
      amountPounds: "",
      status: "recorded",
      billable: "",
      clientId: "",
      paidByUserId: "",
      useMileage: "true",
      mileageMiles: "10",
      mileageRatePence: "45",
      vatRate: "0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.amountPence).toBe(450);
    expect(result.data.resolvedMileageMiles).toBe(10);
    expect(result.data.resolvedMileageRatePence).toBe(45);
  });

  it("accepts empty optional category and positive amount", () => {
    const result = parseExpenseInput({
      description: "Taxi",
      category: "",
      spentAt: "2026-01-15",
      amountPounds: "12.50",
      status: "recorded",
      billable: "",
      clientId: "",
      paidByUserId: "",
      useMileage: "",
      mileageMiles: "",
      mileageRatePence: "",
      vatRate: "20",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.category).toBe("");
    expect(result.data.amountPence).toBe(1250);
  });

  describe("foreign currency", () => {
    const base = { description: "Hotel", status: "recorded", vatRate: "0" };

    it("keeps the original amount and allows a blank sterling amount", () => {
      const result = parseExpenseInput({
        ...base,
        currency: "usd",
        originalAmount: "120.50",
        amountPounds: "",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data).toMatchObject({
        foreignCurrency: "USD",
        originalAmountMinor: 12050,
        amountPence: 0,
      });
    });

    it("requires a positive original amount", () => {
      const result = parseExpenseInput({ ...base, currency: "EUR", originalAmount: "" });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.fieldErrors.originalAmount).toBe("Amount must be positive");
    });

    it("treats GBP and a missing currency as sterling", () => {
      for (const currency of ["GBP", "", undefined]) {
        const result = parseExpenseInput({
          ...base,
          currency,
          originalAmount: "99",
          amountPounds: "12",
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.data).toMatchObject({
          foreignCurrency: null,
          originalAmountMinor: null,
          amountPence: 1200,
        });
      }
    });

    it("ignores the currency for mileage", () => {
      const result = parseExpenseInput({
        ...base,
        category: "Travel",
        currency: "USD",
        originalAmount: "10",
        useMileage: "true",
        mileageMiles: "10",
        mileageRatePence: "45",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.foreignCurrency).toBeNull();
    });
  });
});

describe("unpaid bills", () => {
  const base = {
    description: "Acme Hosting",
    category: "",
    spentAt: "2026-04-03",
    amountPounds: "240",
    billable: "",
    clientId: "",
    paidByUserId: "",
    useMileage: "",
    mileageMiles: "",
    mileageRatePence: "",
    vatRate: "0",
  };

  it("accepts the unpaid status with a due date", () => {
    const result = parseExpenseInput({ ...base, status: "unpaid", dueDate: "2026-05-03" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({ status: "unpaid", dueDate: "2026-05-03" });
  });

  it("refuses a due date before the bill's date", () => {
    const result = parseExpenseInput({ ...base, status: "unpaid", dueDate: "2026-04-01" });
    expect(result).toMatchObject({ ok: false, fieldErrors: { dueDate: expect.any(String) } });
  });

  it("stores a due date only while unpaid and a date paid only when company paid", () => {
    expect(resolveBillDates({ status: "unpaid", dueDate: "2026-05-03", paidOn: "2026-05-01" })).toEqual({
      ok: true,
      dueDate: "2026-05-03",
      paidOn: null,
    });
    expect(resolveBillDates({ status: "company_paid", dueDate: "2026-06-01", paidOn: "2026-05-01" })).toEqual({
      ok: true,
      dueDate: undefined,
      paidOn: "2026-05-01",
    });
    expect(resolveBillDates({ status: "company_paid" })).toEqual({ ok: true, dueDate: undefined, paidOn: undefined });
    expect(resolveBillDates({ status: "reimbursable", paidOn: "2026-05-01" })).toEqual({
      ok: true,
      dueDate: undefined,
      paidOn: null,
    });
  });

  it("leaves nobody to pay back on an unpaid bill", () => {
    expect(normalizeExpensePaymentFields({ status: "unpaid", paidByUserId: "someone" })).toEqual({
      ok: true,
      status: "unpaid",
      paidByUserId: null,
    });
  });
});
