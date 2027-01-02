// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  ClaimBulkActions,
  ClaimSelectionProvider,
  DisallowClaimButton,
  RestoreClaimButton,
  SelectAllClaims,
  SelectClaim,
} from "@/components/expenses/disallow";
import { AlertProvider } from "@/components/ui/alert-dialog";
import { disallowExpenses, restoreExpense } from "@/actions/expenses";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/expenses", () => ({ disallowExpenses: vi.fn(), restoreExpense: vi.fn() }));

const claim = (id: string, status: "reimbursed" | "reimbursable" = "reimbursed") => ({
  id,
  status,
  spentAt: "2024-01-10",
  amountPence: 10_000,
  paidByName: "Sam",
});

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

beforeEach(() => {
  vi.mocked(disallowExpenses).mockResolvedValue({ ok: true });
  vi.mocked(restoreExpense).mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("marking one claim as not allowed", () => {
  it("shows the effect and needs a reason before saving", async () => {
    render(<DisallowClaimButton claim={claim("a")} openingBalancesAsAt={null} />);
    click("Not an allowable claim");
    expect(screen.getByText("Sam was paid back £100.00, and will now owe it to the company.")).toBeTruthy();

    click("Mark as not allowed");
    expect(screen.getByText(/Say why/)).toBeTruthy();
    expect(disallowExpenses).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Why isn't it allowed?"), { target: { value: " Too early " } });
    click("Mark as not allowed");
    await waitFor(() =>
      expect(disallowExpenses).toHaveBeenCalledWith({ expenseIds: ["a"], reason: "Too early" }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Why isn't it allowed?")).toBeNull());
  });

  it("keeps the dialog open with the reason when it is refused", async () => {
    vi.mocked(disallowExpenses).mockResolvedValue({ ok: false, error: "The books are locked" });
    render(<DisallowClaimButton claim={claim("a")} openingBalancesAsAt={null} />);
    click("Not an allowable claim");
    fireEvent.change(screen.getByLabelText("Why isn't it allowed?"), { target: { value: "Too early" } });
    click("Mark as not allowed");
    expect(await screen.findByText("The books are locked")).toBeTruthy();
    expect((screen.getByLabelText("Why isn't it allowed?") as HTMLTextAreaElement).value).toBe("Too early");
  });
});

describe("ticking several on the expenses list", () => {
  it("offers only claims that can be marked, and sends them together", async () => {
    render(
      <ClaimSelectionProvider claims={[claim("a"), claim("b", "reimbursable")]}>
        <ClaimBulkActions openingBalancesAsAt={null} />
        <SelectAllClaims />
        <SelectClaim id="a" label="A" />
        <SelectClaim id="b" label="B" />
        <SelectClaim id="company-paid" label="C" />
      </ClaimSelectionProvider>,
    );
    expect(screen.queryByLabelText("Select C")).toBeNull();
    expect(screen.queryByRole("button", { name: "Not allowable" })).toBeNull();

    fireEvent.click(screen.getByLabelText(/Select all/));
    expect(screen.getByText("2 selected")).toBeTruthy();
    click("Not allowable");
    fireEvent.change(screen.getByLabelText("Why aren't they allowed?"), { target: { value: "Too early" } });
    click("Mark as not allowed");
    await waitFor(() =>
      expect(disallowExpenses).toHaveBeenCalledWith({ expenseIds: ["a", "b"], reason: "Too early" }),
    );
    await waitFor(() => expect(screen.queryByText("2 selected")).toBeNull());
  });
});

describe("restoring a claim", () => {
  it("asks first, and shows why it can't be restored", async () => {
    vi.mocked(restoreExpense).mockResolvedValue({ ok: false, error: "Already claimed for this month" });
    render(
      <AlertProvider>
        <RestoreClaimButton expenseId="a" />
      </AlertProvider>,
    );
    click("Restore claim");
    expect(restoreExpense).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole("button", { name: "Restore claim" });
    fireEvent.click(buttons.at(-1)!);
    expect(await screen.findByText("Already claimed for this month")).toBeTruthy();
    expect(restoreExpense).toHaveBeenCalledWith("a");
  });
});
