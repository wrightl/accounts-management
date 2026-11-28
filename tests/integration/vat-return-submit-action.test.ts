import { beforeEach, describe, expect, it, vi } from "vitest";
import { can, type Role } from "@/lib/roles";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const session = vi.hoisted(() => ({ role: "admin" as string }));
// Stands in for mutate's permission check: the action runs only when the role has the permission it asks for.
vi.mock("@/lib/mutate", () => ({
  mutate: vi.fn(),
  mutateWide: vi.fn(async (permission: string, fn: (ctx: { companyId: string; localUserId: string }) => unknown) =>
    can(session.role as Role, permission as Parameters<typeof can>[1])
      ? fn({ companyId: "c-1", localUserId: "u-1" })
      : { ok: false, error: "You don't have permission to do that." },
  ),
}));
const submitVatReturn = vi.hoisted(() => vi.fn(async () => ({ ok: true, submissionId: "s", receiptId: "r", processingDate: "" })));
vi.mock("@/lib/vat-return/submit", () => ({ submitVatReturn, VAT_DECLARATION: "" }));
vi.mock("@/lib/hmrc/request-context", () => ({ hmrcClientContext: vi.fn(async () => ({})) }));

const { submitVatReturnAction } = await import("@/actions/vat-returns");

const BOXES = {
  vatDueSales: 0,
  vatDueAcquisitions: 0,
  totalVatDue: 0,
  vatReclaimedCurrPeriod: 2000,
  netVatDue: 2000,
  totalValueSalesExVAT: 0,
  totalValuePurchasesExVAT: 100,
  totalValueGoodsSuppliedExVAT: 0,
  totalAcquisitionsExVAT: 0,
};

beforeEach(() => submitVatReturn.mockClear());

describe("submitting from the review page", () => {
  it("is refused for the accountant and co-founders without reaching HMRC", async () => {
    for (const role of ["accountant", "user", "pending"]) {
      session.role = role;
      expect(await submitVatReturnAction("2026-07-01_2026-09-30", BOXES, true), role).toMatchObject({ ok: false });
    }
    expect(submitVatReturn).not.toHaveBeenCalled();
  });

  it("goes ahead for an admin, passing on the declaration and the boxes they saw", async () => {
    session.role = "admin";
    expect(await submitVatReturnAction("2026-07-01_2026-09-30", BOXES, true)).toEqual({ ok: true, receiptId: "r" });
    expect(submitVatReturn).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: "c-1", userId: "u-1", declared: true, expectedBoxes: BOXES }),
    );
  });

  it("refuses boxes that aren't all numbers before doing anything", async () => {
    session.role = "admin";
    expect(await submitVatReturnAction("2026-07-01_2026-09-30", { ...BOXES, netVatDue: "lots" as unknown as number }, true)).toEqual({
      ok: false,
      error: "Check the return again before submitting.",
    });
    expect(submitVatReturn).not.toHaveBeenCalled();
  });
});
