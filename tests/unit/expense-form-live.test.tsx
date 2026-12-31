// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AlertProvider } from "@/components/ui/alert-dialog";
import { ExpenseForm } from "@/components/expenses/expense-form";
import {
  ExpenseAmountCard,
  ExpenseSummaryProvider,
  ExpenseTitle,
} from "@/components/expenses/expense-summary";
import { fetchExpenseExchangeRate } from "@/actions/expenses";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/actions/clients", () => ({ createClient: vi.fn() }));
vi.mock("@/actions/expenses", () => ({
  createExpense: vi.fn(),
  updateExpense: vi.fn(),
  deleteExpense: vi.fn(),
  uploadReceipt: vi.fn(),
  approveExpense: vi.fn(),
  rejectExpense: vi.fn(),
  extractReceiptFields: vi.fn(),
  fetchExpenseExchangeRate: vi.fn(),
}));

const rateMock = vi.mocked(fetchExpenseExchangeRate);

// jsdom has no layout, so the listbox's scroll-to-highlighted call is a no-op here.
Element.prototype.scrollIntoView = () => {};

afterEach(() => {
  cleanup();
  rateMock.mockReset();
});

const saved = {
  id: "00000000-0000-4000-8000-000000000001",
  description: "Train to Leeds",
  category: null,
  spentAt: "2026-04-02",
  amountPence: 1500,
  status: "recorded",
  source: "manual",
  billable: false,
  clientId: null,
  paidByUserId: null,
};

/** The header and form as the expense page lays them out. */
function renderExpensePage(expense: Parameters<typeof ExpenseForm>[0]["expense"] = saved) {
  render(
    <AlertProvider>
      <ExpenseSummaryProvider
        initialDescription={expense!.description}
        initialPence={expense!.amountPence}
        initialOriginal={null}
      >
        {/* The page renders the title inside PageHeader's h1. */}
        <h1>
          <ExpenseTitle fallback={expense!.description} />
        </h1>
        <ExpenseAmountCard />
        <ExpenseForm
          mode="edit"
          expense={expense}
          founders={[]}
          clients={[]}
          canWrite
          mileagePolicy={{ rateEditable: true, lowerRatePence: null }}
        />
      </ExpenseSummaryProvider>
    </AlertProvider>,
  );
}

function type(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

/** Pick an option in the app's listbox Select. */
function choose(label: RegExp, option: string) {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

const title = () => screen.getByRole("heading", { level: 1 }).textContent;

describe("expense page header", () => {
  it("shows the description as you type, and the saved one when it's blank", () => {
    renderExpensePage();
    expect(title()).toBe("Train to Leeds");

    type(/^Description/, "Train to York");
    expect(title()).toBe("Train to York");

    type(/^Description/, "  ");
    expect(title()).toBe("Train to Leeds");
  });

  it("shows the amount as you type, and a dash when it isn't a number", () => {
    renderExpensePage();
    expect(screen.getByText("£15.00")).toBeTruthy();

    type(/^Amount \(£\)/, "42.10");
    expect(screen.getByText("£42.10")).toBeTruthy();

    type(/^Amount \(£\)/, "abc");
    expect(screen.getByText("—")).toBeTruthy();
  });
});

describe("foreign currency amounts", () => {
  it("converts at the Bank of England rate until the GBP amount is typed over", async () => {
    rateMock.mockResolvedValue({ ok: true, foreignPerGbp: 1.25, observationDate: "2026-04-01" });
    renderExpensePage();

    // The amount already typed carries across as the dollar amount.
    choose(/^Currency/, "USD");
    expect((screen.getByLabelText(/^Amount \(US\$\)/) as HTMLInputElement).value).toBe("15");
    expect(await screen.findByText("£12.00")).toBeTruthy();
    expect(screen.getByText("US$15.00 paid")).toBeTruthy();
    expect(rateMock).toHaveBeenCalledWith("USD", "2026-04-02");

    type(/^Amount \(US\$\)/, "20");
    expect(screen.getByText("£16.00")).toBeTruthy();
    expect((screen.getByLabelText(/^Amount in GBP/) as HTMLInputElement).value).toBe("16");

    type(/^Amount in GBP/, "16.20");
    expect(screen.getByText("£16.20")).toBeTruthy();
    expect(screen.getByText(/The Bank of England rate is £1 = 1.25 USD/)).toBeTruthy();

    // A new foreign amount recalculates the GBP amount.
    type(/^Amount \(US\$\)/, "25");
    expect(screen.getByText("£20.00")).toBeTruthy();
  });

  it("asks for the GBP amount when there's no exchange rate", async () => {
    rateMock.mockResolvedValue({ ok: false, error: "No USD exchange rate available" });
    renderExpensePage();

    choose(/^Currency/, "USD");
    expect(await screen.findByText(/No USD exchange rate is available/)).toBeTruthy();
    expect((screen.getByLabelText(/^Amount in GBP/) as HTMLInputElement).value).toBe("");
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("opens a saved foreign expense with its own GBP amount, not a fresh conversion", async () => {
    rateMock.mockResolvedValue({ ok: true, foreignPerGbp: 1.25, observationDate: "2026-04-01" });
    renderExpensePage({
      ...saved,
      amountPence: 1620,
      detectedCurrency: "USD",
      originalAmountMinor: 2000,
    });

    expect(await screen.findByText(/The Bank of England rate is/)).toBeTruthy();
    expect((screen.getByLabelText(/^Amount in GBP/) as HTMLInputElement).value).toBe("16.2");
  });
});

describe("mileage claims", () => {
  const box = () => screen.getByLabelText(/Log as mileage allowance/) as HTMLInputElement;
  const miles = () => screen.queryByLabelText(/^Miles/);
  const category = () => screen.getByLabelText(/^Category/).textContent;

  it("files a claim as Mileage while it's ticked, and goes back to Travel when unticked", () => {
    renderExpensePage();
    choose(/^Category/, "Travel");

    fireEvent.click(box());
    expect(box().checked).toBe(true);
    expect(category()).toContain("Mileage");
    expect(miles()).toBeTruthy();

    fireEvent.click(box());
    expect(category()).toContain("Travel");
    expect(miles()).toBeNull();
  });

  it("starts a claim when Mileage is picked, and ends it when another category is", () => {
    renderExpensePage();
    choose(/^Category/, "Mileage");
    expect(box().checked).toBe(true);
    expect(miles()).toBeTruthy();

    choose(/^Category/, "Office");
    expect(screen.queryByLabelText(/Log as mileage allowance/)).toBeNull();
    expect(miles()).toBeNull();
  });
});

describe("mileage past 10,000 miles", () => {
  function renderClaim(rateEditable: boolean) {
    render(
      <AlertProvider>
        <ExpenseForm
          mode="edit"
          expense={{ ...saved, spentAt: "2026-06-02", category: "Travel" }}
          founders={[]}
          clients={[]}
          canWrite
          mileagePolicy={{ rateEditable, lowerRatePence: null }}
          mileageClaimed={[{ driverId: "me", taxYear: 2026, miles: 9_940 }]}
          defaultDriverId="me"
        />
      </AlertProvider>,
    );
    fireEvent.click(screen.getByLabelText(/Log as mileage allowance/));
    type(/^Miles/, "100");
  }

  it("shows the miles at each rate and the amount, and one rate for a motorcycle", () => {
    renderClaim(false);
    expect(screen.getByTestId("mileage-split").textContent).toContain("60 miles at 55p, 40 miles at 25p");
    expect(screen.getByText("£43.00")).toBeTruthy();

    choose(/^Vehicle/, "Motorcycle");
    expect(screen.queryByTestId("mileage-split")).toBeNull();
    expect(screen.getByText("£24.00")).toBeTruthy();
  });

  it("offers bicycles to limited companies only", () => {
    renderClaim(false);
    fireEvent.click(screen.getByLabelText(/^Vehicle/));
    expect(screen.queryByRole("option", { name: "Bicycle" })).toBeNull();
    cleanup();
    renderClaim(true);
    choose(/^Vehicle/, "Bicycle");
    expect(screen.getByText("£20.00")).toBeTruthy();
  });
});

describe("use of home", () => {
  const people = [
    { id: "00000000-0000-4000-8000-00000000000a", name: "Fran", email: "fran@example.com" },
    { id: "00000000-0000-4000-8000-00000000000b", name: "Sam", email: "sam@example.com" },
  ];
  function renderNew(soleTrader: boolean, founders = people) {
    render(
      <AlertProvider>
        <ExpenseForm
          mode="create"
          founders={founders}
          clients={[]}
          canWrite
          vatRegistered
          soleTrader={soleTrader}
          mileagePolicy={{ rateEditable: !soleTrader, lowerRatePence: null }}
        />
      </AlertProvider>,
    );
    choose(/^Category/, "Use of home");
  }
  const value = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;

  it("works out a sole trader's flat rate from the month and hours", () => {
    renderNew(true);
    expect(value(/^Description/)).toBe("Working from home");
    expect(screen.queryByLabelText(/^Amount/)).toBeNull();
    expect(screen.queryByLabelText(/^VAT/)).toBeNull();
    type(/^Month/, "2026-02");
    expect(value(/^Date \(optional\)/)).toBe("2026-02-28");
    type(/^Hours worked at home/, "60");
    expect(screen.getByTestId("home-amount").textContent).toBe("£18.00");
    expect(screen.queryByLabelText(/^Who worked from home/)).toBeNull();

    fireEvent.click(screen.getByLabelText("My actual costs"));
    expect(screen.getByLabelText(/^Amount \(£\)/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Hours worked at home/)).toBeNull();
  });

  it("offers a company the month or weeks, and asks whose claim it is when nobody is the payer", () => {
    renderNew(false);
    expect(screen.getByTestId("home-amount").textContent).toBe("£26.00");
    choose(/^Time worked at home/, "3 weeks");
    expect(screen.getByTestId("home-amount").textContent).toBe("£18.00");
    expect(screen.getByLabelText(/^Who worked from home/)).toBeTruthy();
    choose(/^Paid by/, "Sam");
    expect(screen.queryByLabelText(/^Who worked from home/)).toBeNull();
  });

  it("keeps an expense saved at actual cost as it was", () => {
    renderExpensePage({ ...saved, category: "Use of home" });
    expect((screen.getByLabelText("My actual costs") as HTMLInputElement).checked).toBe(true);
    expect(value(/^Amount \(£\)/)).toBe("15");
  });
});
