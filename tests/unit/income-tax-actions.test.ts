import { beforeEach, describe, expect, it, vi } from "vitest";
import { can, type Permission, type Role } from "@/lib/roles";

const state = vi.hoisted(() => ({ role: "admin" as string, entityType: "sole_trader" as string }));
const lib = vi.hoisted(() => ({
  saveNino: vi.fn(async () => ({ ok: true as const, changed: true })),
  saveQualifyingIncome: vi.fn(async () => ({ ok: true as const })),
  syncItsaFromHmrc: vi.fn(async () => ({ ok: true as const })),
  linkItsaBusiness: vi.fn(async () => true),
  saveCategoryMappings: vi.fn(async () => ({ ok: true as const, count: 1 })),
  submitQuarterlyUpdate: vi.fn(async () => ({ ok: true as const, submissionId: "sub-1", receiptId: "r-1" })),
  triggerItsaCalculation: vi.fn(async () => ({ ok: true as const, calculationId: "calc-1" })),
  refreshItsaCalculation: vi.fn(async () => ({ status: "pending" as const })),
  saveAnnualFigures: vi.fn(async () => ({ ok: true as const })),
  sendAnnualSummary: vi.fn(async () => ({ ok: true as const })),
  addBroughtForwardLoss: vi.fn(async () => ({ ok: true as const })),
  makeFinalDeclaration: vi.fn(async () => ({ ok: true as const, submissionId: "fd-1", receiptId: "r" })),
}));

vi.mock("server-only", () => ({}));
// Runs the action as `state.role`, refusing it as mutate does when the role lacks the permission.
vi.mock("@/lib/mutate", () => {
  const run = vi.fn(async (permission: Permission, fn: (ctx: object) => unknown) =>
    can(state.role as Role, permission)
      ? fn({ companyId: "company-1", localUserId: "user-1", entityType: state.entityType })
      : { ok: false, error: "You do not have permission to do that." },
  );
  return { mutate: run, mutateWide: run };
});
vi.mock("@/lib/income-tax/settings", () => ({ saveNino: lib.saveNino, saveQualifyingIncome: lib.saveQualifyingIncome }));
vi.mock("@/lib/income-tax/year-end", () => ({
  saveAnnualFigures: lib.saveAnnualFigures,
  sendAnnualSummary: lib.sendAnnualSummary,
  addBroughtForwardLoss: lib.addBroughtForwardLoss,
  makeFinalDeclaration: lib.makeFinalDeclaration,
}));
vi.mock("@/lib/income-tax/calculations", () => ({
  triggerItsaCalculation: lib.triggerItsaCalculation,
  refreshItsaCalculation: lib.refreshItsaCalculation,
}));
vi.mock("@/lib/income-tax/submit", () => ({ submitQuarterlyUpdate: lib.submitQuarterlyUpdate }));
vi.mock("@/lib/income-tax/period-summary", () => ({ saveCategoryMappings: lib.saveCategoryMappings }));
vi.mock("@/lib/hmrc/request-context", () => ({ hmrcClientContext: vi.fn(async () => ({})) }));
vi.mock("@/lib/hmrc/itsa", async () => {
  const actual = await vi.importActual<typeof import("@/lib/hmrc/itsa")>("@/lib/hmrc/itsa");
  return { ...actual, syncItsaFromHmrc: lib.syncItsaFromHmrc, linkItsaBusiness: lib.linkItsaBusiness };
});
vi.mock("@/lib/hmrc/connections", () => ({
  HmrcNotConnectedError: class HmrcNotConnectedError extends Error {
    constructor() {
      super("This company isn't connected to HMRC.");
    }
  },
}));

const {
  addBroughtForwardLossAction,
  linkItsaBusinessAction,
  makeFinalDeclarationAction,
  saveAnnualFiguresAction,
  saveItsaCategoryMappingsAction,
  sendAnnualSummaryAction,
  saveNinoAction,
  saveQualifyingIncomeAction,
  refreshItsaCalculationAction,
  submitQuarterlyUpdateAction,
  syncItsaAction,
  triggerItsaCalculationAction,
} = await import(
  "@/actions/income-tax"
);
const { HmrcNotConnectedError } = await import("@/lib/hmrc/connections");

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "admin";
  state.entityType = "sole_trader";
});

describe("Income Tax actions", () => {
  it("only lets admins change the number, check with HMRC or choose the business", async () => {
    for (const role of ["user", "accountant", "pending"]) {
      state.role = role;
      expect(await saveNinoAction("AB 12 34 56 C")).toMatchObject({ ok: false });
      expect(await syncItsaAction()).toMatchObject({ ok: false });
      expect(await linkItsaBusinessAction("XAIS12345678910")).toMatchObject({ ok: false });
    }
    expect(lib.saveNino).not.toHaveBeenCalled();
    expect(lib.syncItsaFromHmrc).not.toHaveBeenCalled();
    expect(lib.linkItsaBusiness).not.toHaveBeenCalled();
  });

  it("lets anyone who prepares returns fill in the in-scope check", async () => {
    state.role = "accountant";
    expect(await saveQualifyingIncomeAction({ "2025-26": "35,000" })).toEqual({ ok: true });
    state.role = "pending";
    expect(await saveQualifyingIncomeAction({ "2025-26": "35,000" })).toMatchObject({ ok: false });
    expect(lib.saveQualifyingIncome).toHaveBeenCalledTimes(1);
  });

  it("lets anyone who prepares returns choose the HMRC lines, the accountant included", async () => {
    const entries = [{ category: "Subsistence", line: "businessEntertainmentCosts", disallowable: true }];
    state.role = "accountant";
    expect(await saveItsaCategoryMappingsAction(entries)).toEqual({ ok: true });
    expect(lib.saveCategoryMappings).toHaveBeenCalledWith("company-1", "user-1", entries);
    state.role = "pending";
    expect(await saveItsaCategoryMappingsAction(entries)).toMatchObject({ ok: false });
    expect(lib.saveCategoryMappings).toHaveBeenCalledTimes(1);
  });

  it("only lets admins send a quarterly update", async () => {
    for (const role of ["user", "accountant", "pending"]) {
      state.role = role;
      expect(await submitQuarterlyUpdateAction("2027-07-05", {})).toMatchObject({ ok: false });
    }
    expect(lib.submitQuarterlyUpdate).not.toHaveBeenCalled();
    state.role = "admin";
    expect(await submitQuarterlyUpdateAction("2027-07-05", { a: 1 })).toEqual({ ok: true, id: "sub-1" });
    expect(lib.submitQuarterlyUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: "company-1", userId: "user-1", slug: "2027-07-05", expectedBody: { a: 1 } }),
    );
  });

  it("only lets admins ask HMRC for a tax calculation", async () => {
    state.role = "accountant";
    expect(await triggerItsaCalculationAction("2026-27")).toMatchObject({ ok: false });
    expect(await refreshItsaCalculationAction("calc-1")).toMatchObject({ ok: false });
    expect(lib.triggerItsaCalculation).not.toHaveBeenCalled();
    state.role = "admin";
    expect(await triggerItsaCalculationAction("2026-27")).toEqual({ ok: true, id: "calc-1" });
    expect(await triggerItsaCalculationAction("26-27")).toMatchObject({ ok: false });
    expect(await refreshItsaCalculationAction("calc-1")).toEqual({ ok: true, status: "pending" });
    lib.refreshItsaCalculation.mockResolvedValueOnce({ status: "not_found" } as never);
    expect(await refreshItsaCalculationAction("nope")).toMatchObject({ ok: false });
  });

  it("lets anyone who prepares returns enter year-end figures, but only admins send them or declare", async () => {
    state.role = "accountant";
    expect(await saveAnnualFiguresAction("2025-26", {}, true)).toEqual({ ok: true });
    expect(await sendAnnualSummaryAction("2025-26")).toMatchObject({ ok: false });
    expect(await addBroughtForwardLossAction("2024-25", "100", "2025-26")).toMatchObject({ ok: false });
    expect(await makeFinalDeclarationAction("2025-26", "calc", true, true)).toMatchObject({ ok: false });
    expect(lib.makeFinalDeclaration).not.toHaveBeenCalled();
    state.role = "admin";
    expect(await makeFinalDeclarationAction("2025-26", "calc", true, true)).toEqual({ ok: true, id: "fd-1" });
    expect(lib.makeFinalDeclaration).toHaveBeenCalledWith(
      expect.objectContaining({ taxYear: "2025-26", calculationId: "calc", declared: true, otherIncomeConfirmed: true }),
    );
    expect(await makeFinalDeclarationAction("25-26", "calc", true, true)).toMatchObject({ ok: false });
  });

  it("refuses a limited company", async () => {
    state.entityType = "limited_company";
    expect(await saveNinoAction("AB 12 34 56 C")).toMatchObject({ ok: false });
    expect(await saveQualifyingIncomeAction({})).toMatchObject({ ok: false });
    expect(lib.saveNino).not.toHaveBeenCalled();
  });

  it("says when the choice was saved but HMRC's dates weren't fetched", async () => {
    lib.syncItsaFromHmrc.mockResolvedValueOnce({ ok: false, reason: "missing_scopes" } as never);
    expect(await linkItsaBusinessAction("XAIS12345678910")).toEqual({
      ok: false,
      error: "Saved, but Connect to HMRC again so Alfa can see your Income Tax.",
    });
  });

  it("keeps the chosen business when the connection has gone, and says so", async () => {
    lib.syncItsaFromHmrc.mockRejectedValueOnce(new HmrcNotConnectedError());
    expect(await linkItsaBusinessAction("XAIS12345678910")).toEqual({
      ok: false,
      error: "Saved, but This company isn't connected to HMRC.",
    });
    expect(lib.linkItsaBusiness).toHaveBeenCalledWith("company-1", "XAIS12345678910");
  });
});
