import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

const { LEGAL_TERMS_VERSION } = await import("@/lib/legal");
const { hasAcceptedCurrentTerms, requireCurrentTerms, safeNextPath } = await import("@/lib/terms");

describe("safeNextPath", () => {
  it("keeps paths inside the app", () => {
    expect(safeNextPath("/dashboard")).toBe("/dashboard");
    expect(safeNextPath("/demo?x=1")).toBe("/demo?x=1");
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "dashboard",
    "",
    "/\tevil",
  ])("falls back for %j", (raw) => {
    expect(safeNextPath(raw)).toBe("/onboarding");
  });

  it("falls back for missing values", () => {
    expect(safeNextPath(null)).toBe("/onboarding");
    expect(safeNextPath(undefined, "/dashboard")).toBe("/dashboard");
  });
});

describe("hasAcceptedCurrentTerms", () => {
  it("needs the current version", () => {
    expect(hasAcceptedCurrentTerms(null)).toBe(false);
    expect(hasAcceptedCurrentTerms({ termsAcceptedVersion: null })).toBe(false);
    expect(hasAcceptedCurrentTerms({ termsAcceptedVersion: "2020-01-01" })).toBe(false);
    expect(hasAcceptedCurrentTerms({ termsAcceptedVersion: LEGAL_TERMS_VERSION })).toBe(true);
  });
});

describe("requireCurrentTerms", () => {
  const person = { isPlatformAdmin: false, companyId: "company-1" };

  it("sends someone who hasn't agreed to the gate", () => {
    expect(() => requireCurrentTerms(person, { termsAcceptedVersion: "2020-01-01" }, "/dashboard")).toThrow(
      "REDIRECT:/accept-terms?next=%2Fdashboard",
    );
  });

  it("lets someone who has agreed through", () => {
    expect(() =>
      requireCurrentTerms(person, { termsAcceptedVersion: LEGAL_TERMS_VERSION }, "/dashboard"),
    ).not.toThrow();
  });

  it("leaves platform operators with no company alone", () => {
    expect(() =>
      requireCurrentTerms({ isPlatformAdmin: true, companyId: null }, null, "/dashboard"),
    ).not.toThrow();
  });

  it("gates a platform operator who uses a company", () => {
    expect(() =>
      requireCurrentTerms({ isPlatformAdmin: true, companyId: "company-1" }, null, "/dashboard"),
    ).toThrow("REDIRECT:/accept-terms?next=%2Fdashboard");
  });

  it("leaves a support view alone", () => {
    expect(() =>
      requireCurrentTerms({ isPlatformAdmin: true, companyId: "company-1", support: {} }, null, "/dashboard"),
    ).not.toThrow();
  });

  it("gates a platform operator setting up a company", () => {
    expect(() =>
      requireCurrentTerms({ isPlatformAdmin: true, companyId: null }, null, "/onboarding", {
        settingUpCompany: true,
      }),
    ).toThrow("REDIRECT:/accept-terms?next=%2Fonboarding");
  });
});
