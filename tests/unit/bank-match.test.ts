import { describe, it, expect } from "vitest";
import {
  canSettleInvoiceBalance,
  namesInvoice,
  overpaymentAllowancePence,
  pickBestBankTxForInvoice,
  pickBestMatch,
  scoreBankTxForInvoice,
  scoreMatch,
} from "@/lib/bank/match";

const tx = {
  amountPence: 25000,
  bookedAt: "2026-04-02",
  reference: "DD-2026-0001 lunch",
  description: null,
  counterparty: "Acme Ltd",
};

describe("bank match scorer", () => {
  it("rejects amount mismatches", () => {
    expect(
      scoreMatch(tx, { id: "a", amountPence: 24999, date: "2026-04-02" }),
    ).toBe(0);
  });

  it("rejects dates outside the 90-day window", () => {
    expect(
      scoreMatch(tx, { id: "a", amountPence: 25000, date: "2026-01-01" }),
    ).toBe(0);
  });

  it("still scores matches several weeks from the invoice date", () => {
    const withClient = {
      id: "hit",
      amountPence: 25000,
      date: "2026-03-01",
      clientName: "Jane Smith",
      companyName: "Acme Ltd",
    };
    expect(scoreMatch(tx, withClient)).toBeGreaterThanOrEqual(70);
  });

  it("prefers an invoice number found in the bank reference", () => {
    const withNumber = {
      id: "hit",
      amountPence: 25000,
      date: "2026-04-01",
      invoiceNumber: "DD-2026-0001",
      clientName: "Jane",
      companyName: "Acme Ltd",
    };
    const sameAmount = {
      id: "miss",
      amountPence: 25000,
      date: "2026-04-02",
    };
    expect(scoreMatch(tx, withNumber)).toBeGreaterThan(scoreMatch(tx, sameAmount));
    expect(pickBestMatch(tx, [sameAmount, withNumber])?.candidate.id).toBe("hit");
  });

  it("boosts counterparty similarity against client company", () => {
    const withClient = {
      id: "hit",
      amountPence: 25000,
      date: "2026-04-02",
      clientName: "Jane Smith",
      companyName: "Acme Ltd",
    };
    const withoutClient = {
      id: "miss",
      amountPence: 25000,
      date: "2026-04-02",
    };
    expect(scoreMatch(tx, withClient)).toBeGreaterThan(scoreMatch(tx, withoutClient));
  });
});

describe("scoreBankTxForInvoice", () => {
  const invoice = {
    id: "inv-1",
    number: "DD-2026-0001",
    name: "Jane Smith",
    companyName: "Acme Ltd",
    balancePence: 25000,
    dueDate: "2026-04-10",
  };

  it("scores matching incoming transaction", () => {
    const breakdown = scoreBankTxForInvoice(tx, invoice, "2026-04-02");
    expect(breakdown.total).toBeGreaterThanOrEqual(70);
    expect(breakdown.invoiceRefScore).toBeGreaterThanOrEqual(80);
    expect(breakdown.counterpartyScore).toBeGreaterThanOrEqual(80);
  });

  it("accepts a slight overpayment but not a large one", () => {
    const over = { ...tx, amountPence: 25_500 };
    expect(scoreBankTxForInvoice(over, invoice, "2026-04-02").total).toBeGreaterThanOrEqual(70);
    const far = { ...tx, amountPence: 30_000 };
    expect(scoreBankTxForInvoice(far, invoice, "2026-04-02").total).toBe(0);
  });

  it("rejects outgoing transactions", () => {
    const outgoing = { ...tx, amountPence: -25000 };
    expect(scoreBankTxForInvoice(outgoing, invoice, "2026-04-02").total).toBe(0);
  });

  it("picks best bank tx for invoice", () => {
    const worse = {
      amountPence: 25000,
      bookedAt: "2026-04-02",
      reference: "misc",
      description: null,
      counterparty: "Unknown",
    };
    const result = pickBestBankTxForInvoice([worse, tx], invoice, "2026-04-02");
    expect(result?.tx.reference).toBe("DD-2026-0001 lunch");
  });
});

describe("old debts", () => {
  const old = { id: "a", amountPence: 25000, date: "2024-01-01", oldDebt: true };
  const tx = { amountPence: 25000, bookedAt: "2026-04-02" };

  it("scores below the suggestion threshold on the amount alone", () => {
    expect(scoreMatch(tx, old)).toBeLessThan(70);
    expect(scoreMatch(tx, old)).toBeGreaterThan(0);
  });

  it("reaches the threshold with a matching invoice reference", () => {
    expect(
      scoreMatch(
        { ...tx, reference: "INV-77" },
        { ...old, invoiceNumber: "INV-77" },
      ),
    ).toBeGreaterThanOrEqual(70);
  });

  it("settles the oldest of two identical debts first", () => {
    const candidate = (id: string, date: string) => ({
      ...old,
      id,
      date,
      clientName: "Acme",
    });
    const credit = { ...tx, counterparty: "Acme" };
    const older = candidate("older", "2023-01-01");
    const newer = candidate("newer", "2024-06-01");
    expect(pickBestMatch(credit, [newer, older])?.candidate.id).toBe("older");
    expect(pickBestMatch(credit, [older, newer])?.candidate.id).toBe("older");
  });

    it("still rejects a different amount", () => {
    expect(scoreMatch({ ...tx, amountPence: 1 }, old)).toBe(0);
  });

  it("keeps a closer date's higher score", () => {
    expect(
      scoreMatch(tx, { ...old, date: "2026-04-02" }),
    ).toBeGreaterThan(30);
  });
});

describe("canSettleInvoiceBalance", () => {
  it("allows 5% over the balance, or £10 on small invoices", () => {
    expect(overpaymentAllowancePence(100_000)).toBe(5_000);
    expect(overpaymentAllowancePence(5_000)).toBe(1_000);
    expect(canSettleInvoiceBalance(105_000, 100_000)).toBe(true);
    expect(canSettleInvoiceBalance(105_001, 100_000)).toBe(false);
    expect(canSettleInvoiceBalance(6_000, 5_000)).toBe(true);
    expect(canSettleInvoiceBalance(1, 5_000)).toBe(true);
    expect(canSettleInvoiceBalance(0, 5_000)).toBe(false);
  });
});

describe("namesInvoice", () => {
  const quoting = (reference: string | null, description: string | null = null) => ({ ...tx, reference, description });

  it("finds the whole number, however it is punctuated", () => {
    for (const reference of ["BWA-2026-0115", "inv bwa 2026 0115 thanks", "BWA20260115", "Pay:BWA/2026/0115."]) {
      expect(namesInvoice(quoting(reference), "BWA-2026-0115")).toBe(true);
    }
    expect(namesInvoice(quoting(null, "BWA-2026-0115"), "BWA-2026-0115")).toBe(true);
  });

  it("doesn't take part of a number, or a similar one, for it", () => {
    for (const reference of ["BWA-2026-0103", "BWA-2026-01150", "XBWA-2026-0115", "2026", null]) {
      expect(namesInvoice(quoting(reference), "BWA-2026-0115")).toBe(false);
    }
    expect(namesInvoice(quoting("Paid 12 Dec"), "12")).toBe(false);
    expect(namesInvoice(quoting("anything"), null)).toBe(false);
    expect(namesInvoice(quoting("anything"), "--")).toBe(false);
  });
});
