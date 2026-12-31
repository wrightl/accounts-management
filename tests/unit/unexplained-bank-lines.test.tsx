// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { UnexplainedPayment } from "@/lib/bank/unexplained";

const actions = vi.hoisted(() => ({
  explainBankCreditsAction: vi.fn(),
  explainOwnerTransactionsAction: vi.fn(),
}));
vi.mock("@/actions/bank", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { UnexplainedBankLines } = await import("@/components/income-tax/unexplained-bank-lines");
const { expenseCategoryForBankLabel } = await import("@/lib/bank/categories");

Element.prototype.scrollIntoView = () => {};
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

beforeEach(() => {
  actions.explainBankCreditsAction.mockReset().mockResolvedValue({ ok: true });
  actions.explainOwnerTransactionsAction.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

const payment = (over: Partial<UnexplainedPayment> = {}): UnexplainedPayment => ({
  bankTransactionId: "tx-1",
  bookedAt: "2026-05-01",
  payee: "Trainline",
  amountPence: 2_000,
  spendingCategory: "Travel",
  hasSuggestion: false,
  locked: false,
  ...over,
});

function show(p: UnexplainedPayment, canWrite = true) {
  render(
    <UnexplainedBankLines
      lines={{ payments: [p], out: { count: 3, pence: 9_000 }, in: { count: 1, pence: 500 } }}
      range={{ from: "2026-04-06", to: "2026-07-05" }}
      returnTo="/income-tax/2026-07-05"
      canWrite={canWrite}
    />,
  );
}

describe("the quarterly update's unexplained bank lines", () => {
  it("opens the expense form for the payment and comes back here", () => {
    show(payment());
    expect(screen.getByRole("link", { name: "Record as expense" }).getAttribute("href")).toBe(
      "/expenses/new?bankTransactionId=tx-1&returnTo=%2Fincome-tax%2F2026-07-05",
    );
    expect(screen.getByRole("link", { name: "See 2 more on Transactions" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See money in" }).getAttribute("href")).toContain("type=incoming");
  });

  it("points a suggested match at Transactions instead of a second expense", () => {
    show(payment({ hasSuggestion: true }));
    expect(screen.getByRole("link", { name: "Check suggested match" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Record as expense" })).toBeNull();
  });

  it("offers nothing to change on a locked payment or to someone who can't change the books", () => {
    show(payment({ locked: true }));
    expect(screen.queryByRole("link", { name: "Record as expense" })).toBeNull();
    cleanup();
    show(payment(), false);
    expect(screen.queryByRole("link", { name: "Record as expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not an expense" })).toBeNull();
  });

  it("starts a tax payment on Tax or loan, and saves it", async () => {
    show(payment({ spendingCategory: "Tax payments" }));
    fireEvent.click(screen.getByRole("button", { name: "Not an expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Save", hidden: true }));
    await waitFor(() =>
      expect(actions.explainBankCreditsAction).toHaveBeenCalledWith({
        transactionIds: ["tx-1"],
        matchType: "tax_or_loan",
        note: null,
      }),
    );
  });

  it("saves drawings through the owner action", async () => {
    show(payment());
    fireEvent.click(screen.getByRole("button", { name: "Not an expense" }));
    fireEvent.click(screen.getByLabelText("Type"));
    fireEvent.click(screen.getByRole("option", { name: "Drawings", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save", hidden: true }));
    await waitFor(() => expect(actions.explainOwnerTransactionsAction).toHaveBeenCalled());
    expect(actions.explainBankCreditsAction).not.toHaveBeenCalled();
  });
});

describe("the expense category a bank label starts from", () => {
  it("uses labels that are expense categories, and leaves the rest blank", () => {
    expect(expenseCategoryForBankLabel("Travel")).toBe("Travel");
    expect(expenseCategoryForBankLabel("Tax payments")).toBeNull();
    expect(expenseCategoryForBankLabel("My own label")).toBeNull();
    expect(expenseCategoryForBankLabel(null)).toBeNull();
  });
});
