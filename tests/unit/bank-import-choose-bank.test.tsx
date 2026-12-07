/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const getBankImportContext = vi.fn();
const chooseImportBank = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/bank", () => ({
  getBankImportContext: () => getBankImportContext(),
  chooseImportBank: (form: FormData) => chooseImportBank(form),
  importBankCsv: vi.fn(),
}));

import { BankImportForm } from "@/components/bank/bank-import-form";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BankImportForm with no bank chosen", () => {
  it("asks which bank, with none picked, then shows the upload for that bank", async () => {
    getBankImportContext
      .mockResolvedValueOnce({ ok: false, error: "Choose your bank", needsBank: true })
      .mockResolvedValueOnce({
        ok: true,
        provider: "lloyds",
        bankLabel: "Lloyds",
        savedMapping: null,
        importHelp: null,
        expectedColumns: ["Transaction Date"],
      });
    chooseImportBank.mockResolvedValue({ ok: true, id: "c1" });

    render(<BankImportForm />);

    const button = await screen.findByRole("button", { name: "Continue" });
    expect(screen.getByText(/Which bank is this statement from/)).toBeTruthy();
    expect(screen.getByText("Select a bank…")).toBeTruthy();
    expect(screen.queryByText(/Choose your bank in Settings/)).toBeNull();

    fireEvent.submit(button.closest("form")!);

    await waitFor(() => expect(screen.getByLabelText(/Statement file/)).toBeTruthy());
    expect(chooseImportBank).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Lloyds")).toBeTruthy();
  });

  it("shows the error and stays on the picker when the bank can't be saved", async () => {
    getBankImportContext.mockResolvedValue({ ok: false, error: "Choose your bank", needsBank: true });
    chooseImportBank.mockResolvedValue({
      ok: false,
      error: "Choose a bank",
      fieldErrors: { bankProvider: "Choose a bank" },
    });

    render(<BankImportForm />);
    const button = await screen.findByRole("button", { name: "Continue" });
    fireEvent.submit(button.closest("form")!);

    expect(await screen.findByText("Choose a bank")).toBeTruthy();
    expect(getBankImportContext).toHaveBeenCalledTimes(1);
  });
});
