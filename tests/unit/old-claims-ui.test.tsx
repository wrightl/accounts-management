// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { settleOldClaims } from "@/actions/ledger";
import { OldClaims } from "@/components/ledger/old-claims";
import type { OldClaim } from "@/lib/expenses/settle";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/ledger", () => ({ settleOldClaims: vi.fn(), unsettleOldClaim: vi.fn() }));

const claim = (id: string, values: Partial<OldClaim> = {}): OldClaim => ({
  id,
  reference: `EXP-${id}`,
  description: `Claim ${id}`,
  spentAt: "2025-06-01",
  amountPence: 1_000,
  personId: "sam",
  personName: "Sam",
  hasOpeningBalance: true,
  reimbursementId: null,
  ...values,
});
const claims = [
  claim("a"),
  claim("b"),
  claim("run", { reimbursementId: "r1" }),
  claim("jo", { personId: "jo", personName: "Jo", hasOpeningBalance: false }),
];
const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });

beforeEach(() => vi.mocked(settleOldClaims).mockResolvedValue({ ok: true }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("claims from before the opening balances", () => {
  it("ticks only claims by people with an opening balance, not on a reimbursement", async () => {
    render(<OldClaims claims={claims} asAt="2026-03-31" canOpenReimbursements />);
    expect(box("EXP-a Claim a").checked).toBe(true);
    expect(box("EXP-run Claim run").checked).toBe(false);
    expect(box("EXP-run Claim run").disabled).toBe(true);
    expect(box("EXP-jo Claim jo").checked).toBe(false);
    expect(screen.getByText(/No opening balance was entered for Jo/)).toBeTruthy();
    expect(screen.getByText("2 selected, £20.00")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Take it off first" }).getAttribute("href")).toBe("/reimbursements/r1");

    fireEvent.click(box("EXP-b Claim b"));
    expect(box("Select all claims by Sam").indeterminate).toBe(true);
    fireEvent.click(box("Select all claims by Jo"));
    fireEvent.click(screen.getByRole("button", { name: "Mark as included" }));
    await waitFor(() => expect(settleOldClaims).toHaveBeenCalledWith(["a", "jo"]));
  });

  it("doesn't link an accountant to a reimbursement they can't open, and shows a refusal", async () => {
    vi.mocked(settleOldClaims).mockResolvedValue({ ok: false, error: "Something changed" });
    render(<OldClaims claims={claims} asAt="2026-03-31" canOpenReimbursements={false} />);
    expect(screen.queryByRole("link", { name: "Take it off first" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark as included" }));
    expect(await screen.findByText("Something changed")).toBeTruthy();
    expect(box("EXP-a Claim a").checked).toBe(true);
  });
});
