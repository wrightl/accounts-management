import { describe, expect, it } from "vitest";
import {
  appendMileageDescription,
  hmrcMileageRatePence,
  mileageAmountPence,
  mileagePolicyOf,
  mileageRateToStore,
  suggestedMileageRatePence,
  withMileagePolicy,
} from "@/lib/expenses/mileage";

const soleTrader = mileagePolicyOf({ entityType: "sole_trader", defaultMileageRatePence: 40 });
const company = mileagePolicyOf({ entityType: "limited_company", defaultMileageRatePence: null });
const companyAt40 = mileagePolicyOf({ entityType: "limited_company", defaultMileageRatePence: 40 });

describe("hmrcMileageRatePence", () => {
  it("is 45p for journeys before 6 April 2026 and 55p from that day", () => {
    expect(hmrcMileageRatePence("2025-12-01")).toBe(45);
    expect(hmrcMileageRatePence("2026-04-05")).toBe(45);
    expect(hmrcMileageRatePence("2026-04-06")).toBe(55);
    expect(hmrcMileageRatePence("2026-11-30")).toBe(55);
  });
});

describe("mileagePolicyOf", () => {
  it("ignores a sole trader's saved rate, as simplified expenses use HMRC's", () => {
    expect(soleTrader).toEqual({ rateEditable: false, lowerRatePence: null });
  });

  it("keeps a company's own rate", () => {
    expect(companyAt40).toEqual({ rateEditable: true, lowerRatePence: 40 });
  });
});

describe("suggestedMileageRatePence", () => {
  it("is HMRC's rate for the journey date", () => {
    expect(suggestedMileageRatePence(company, "2026-03-31")).toBe(45);
    expect(suggestedMileageRatePence(company, "2026-05-01")).toBe(55);
  });

  it("uses a company's own rate only while it is below HMRC's", () => {
    expect(suggestedMileageRatePence(companyAt40, "2026-05-01")).toBe(40);
    const at50 = mileagePolicyOf({ entityType: "limited_company", defaultMileageRatePence: 50 });
    expect(suggestedMileageRatePence(at50, "2026-03-01")).toBe(45);
    expect(suggestedMileageRatePence(at50, "2026-05-01")).toBe(50);
  });
});

describe("mileageRateToStore", () => {
  it("gives a sole trader HMRC's rate whatever rate was sent", () => {
    expect(mileageRateToStore(soleTrader, { date: "2026-05-01", miles: 10, postedRatePence: 45 })).toBe(55);
    expect(mileageRateToStore(soleTrader, { date: "2026-05-01", miles: 10, postedRatePence: 90 })).toBe(55);
  });

  it("keeps a sole trader's saved rate when the claim's miles and date are unchanged", () => {
    const existing = { date: "2026-05-01", miles: 10, ratePence: 45 };
    expect(
      mileageRateToStore(soleTrader, { date: "2026-05-01", miles: 10, postedRatePence: 45 }, existing),
    ).toBe(45);
  });

  it("moves a sole trader's saved claim to HMRC's rate when asked, or when miles or date change", () => {
    const existing = { date: "2026-05-01", miles: 10, ratePence: 45 };
    expect(
      mileageRateToStore(soleTrader, { date: "2026-05-01", miles: 10, postedRatePence: 55 }, existing),
    ).toBe(55);
    expect(
      mileageRateToStore(soleTrader, { date: "2026-05-01", miles: 12, postedRatePence: 45 }, existing),
    ).toBe(55);
    expect(
      mileageRateToStore(soleTrader, { date: "2026-05-02", miles: 10, postedRatePence: 45 }, existing),
    ).toBe(55);
  });

  it("keeps the rate a company sent, or fills in its suggested rate", () => {
    expect(mileageRateToStore(company, { date: "2026-05-01", miles: 10, postedRatePence: 30 })).toBe(30);
    expect(mileageRateToStore(company, { date: "2026-05-01", miles: 10, postedRatePence: null })).toBe(55);
    expect(mileageRateToStore(companyAt40, { date: "2026-05-01", miles: 10, postedRatePence: null })).toBe(40);
  });
});

describe("withMileagePolicy", () => {
  const claim = {
    useMileage: true,
    spentAt: "2026-05-01",
    mileageMiles: 10.5,
    mileageRatePence: 45,
    amountPence: 473,
    resolvedMileageMiles: 11,
    resolvedMileageRatePence: 45,
  };

  it("sets the rate and amount for a sole trader from HMRC's rate", () => {
    const out = withMileagePolicy(claim, soleTrader);
    expect(out.resolvedMileageRatePence).toBe(55);
    expect(out.amountPence).toBe(578);
  });

  it("leaves an expense that isn't a mileage claim alone", () => {
    const plain = { ...claim, useMileage: false };
    expect(withMileagePolicy(plain, soleTrader)).toBe(plain);
  });
});

describe("mileageAmountPence", () => {
  it("multiplies miles by rate and rounds to whole pence", () => {
    expect(mileageAmountPence(84, 45)).toBe(3780);
    expect(mileageAmountPence(1, 55)).toBe(55);
    expect(mileageAmountPence(10.5, 45)).toBe(473);
  });

  it("rejects non-positive values", () => {
    expect(() => mileageAmountPence(0, 45)).toThrow();
    expect(() => mileageAmountPence(10, 0)).toThrow();
  });
});

describe("appendMileageDescription", () => {
  it("appends mileage suffix once", () => {
    const base = "Client visit";
    const once = appendMileageDescription(base, 84, 45);
    expect(once).toBe("Client visit (84 miles @ 45p/mi)");
    expect(appendMileageDescription(once, 84, 45)).toBe(once);
  });

  it("replaces the suffix when the rate changes", () => {
    const at45 = appendMileageDescription("Client visit", 84, 45);
    expect(appendMileageDescription(at45, 84, 55)).toBe("Client visit (84 miles @ 55p/mi)");
  });
});
