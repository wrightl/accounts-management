import { describe, expect, it } from "vitest";
import {
  appendMileageDescription,
  hmrcMileageRatePence,
  mileageAmountPence,
  mileagePolicyOf,
  fullRateMilesLeft,
  priceMileageClaim,
  vehicleError,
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

describe("priceMileageClaim", () => {
  const claim = { date: "2026-05-01", miles: 100, vehicle: "car_or_van", fullRateMilesLeft: 10_000 } as const;
  const saved = {
    date: "2026-05-01",
    miles: 100,
    ratePence: 45,
    vehicle: "car_or_van",
    lowerRateMiles: null,
    lowerRatePence: null,
    sameDriver: true,
  } as const;
  const none = { lowerRateMiles: null, lowerRatePence: null };

  it("gives a sole trader HMRC's rate whatever rate was sent", () => {
    expect(priceMileageClaim(soleTrader, { ...claim, postedRatePence: 90 })).toEqual({
      ratePence: 55,
      amountPence: 5_500,
      ...none,
    });
  });

  it("keeps a saved claim as it is until its miles, date, vehicle, person or rate change", () => {
    const keep = (c: object, s: object = {}) =>
      priceMileageClaim(soleTrader, { ...claim, postedRatePence: 45, ...c }, { ...saved, ...s }).ratePence;
    expect(keep({})).toBe(45);
    expect(keep({ postedRatePence: 55 })).toBe(55);
    expect(keep({ miles: 120 })).toBe(55);
    expect(keep({ date: "2026-05-02" })).toBe(55);
    expect(keep({ vehicle: "motorcycle" })).toBe(24);
    expect(keep({}, { sameDriver: false })).toBe(55);
    // Saved split too, even though no full rate miles are left now.
    expect(
      priceMileageClaim(
        soleTrader,
        { ...claim, postedRatePence: 55, fullRateMilesLeft: 0 },
        { ...saved, ratePence: 55, lowerRateMiles: 40, lowerRatePence: 25 },
      ),
    ).toEqual({ ratePence: 55, lowerRateMiles: 40, lowerRatePence: 25, amountPence: 60 * 55 + 40 * 25 });
  });

  it("splits a claim that crosses 10,000 miles, and puts the next one all at 25p", () => {
    expect(priceMileageClaim(soleTrader, { ...claim, postedRatePence: null, fullRateMilesLeft: 60 })).toEqual({
      ratePence: 55,
      lowerRateMiles: 40,
      lowerRatePence: 25,
      amountPence: 60 * 55 + 40 * 25,
    });
    expect(priceMileageClaim(company, { ...claim, postedRatePence: 55, fullRateMilesLeft: 0 })).toEqual({
      ratePence: 55,
      lowerRateMiles: 100,
      lowerRatePence: 25,
      amountPence: 2_500,
    });
    expect(
      priceMileageClaim(soleTrader, { ...claim, postedRatePence: null, fullRateMilesLeft: 100 }),
    ).toMatchObject(none);
  });

  it("pays a rate a company typed on every mile", () => {
    const over = { ...claim, fullRateMilesLeft: 0 };
    expect(priceMileageClaim(company, { ...over, postedRatePence: 30 })).toEqual({
      ratePence: 30,
      amountPence: 3_000,
      ...none,
    });
    // Its saved rate is the suggested one, so the limit applies to that.
    expect(priceMileageClaim(companyAt40, { ...over, postedRatePence: null })).toMatchObject({
      ratePence: 40,
      lowerRateMiles: 100,
    });
    // A company paying less than 25p never pays more after the limit.
    const at20 = mileagePolicyOf({ entityType: "limited_company", defaultMileageRatePence: 20 });
    expect(priceMileageClaim(at20, { ...over, postedRatePence: null })).toMatchObject({ ratePence: 20, ...none });
  });

  it("has one rate for motorcycles and bicycles, however many miles", () => {
    const over = { ...claim, postedRatePence: null, fullRateMilesLeft: 0 };
    expect(priceMileageClaim(soleTrader, { ...over, vehicle: "motorcycle" })).toMatchObject({ ratePence: 24, ...none });
    expect(priceMileageClaim(company, { ...over, vehicle: "bicycle" })).toMatchObject({ ratePence: 20, ...none });
    expect(vehicleError(soleTrader, "bicycle")).toMatch(/bicycles/);
    expect(vehicleError(company, "bicycle")).toBeNull();
  });
});

describe("fullRateMilesLeft", () => {
  it("counts one person's miles in the journey's own tax year", () => {
    const claimed = [
      { driverId: "a", taxYear: 2026, miles: 9_900 },
      { driverId: "b", taxYear: 2026, miles: 500 },
      { driverId: "a", taxYear: 2025, miles: 12_000 },
    ];
    expect(fullRateMilesLeft(claimed, "a", "2026-04-06")).toBe(100);
    expect(fullRateMilesLeft(claimed, "a", "2026-04-05")).toBe(0);
    expect(fullRateMilesLeft(claimed, "b", "2027-04-05")).toBe(9_500);
    expect(fullRateMilesLeft(claimed, "c", "2026-05-01")).toBe(10_000);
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
    const out = withMileagePolicy(claim, soleTrader, 10_000);
    expect(out.resolvedMileageRatePence).toBe(55);
    expect(out.amountPence).toBe(578);
    expect(out.mileageVehicle).toBe("car_or_van");
  });

  it("leaves an expense that isn't a mileage claim alone", () => {
    const plain = { ...claim, useMileage: false };
    expect(withMileagePolicy(plain, soleTrader, 0)).toEqual({
      ...plain,
      mileageVehicle: null,
      lowerRateMiles: null,
      lowerRatePence: null,
    });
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
    const once = appendMileageDescription(base, 84, { ratePence: 45 });
    expect(once).toBe("Client visit (84 miles @ 45p/mi)");
    expect(appendMileageDescription(once, 84, { ratePence: 45 })).toBe(once);
  });

  it("replaces the suffix when the rate changes", () => {
    const at45 = appendMileageDescription("Client visit", 84, { ratePence: 45 });
    expect(appendMileageDescription(at45, 84, { ratePence: 55 })).toBe("Client visit (84 miles @ 55p/mi)");
  });

  it("shows the miles at each rate, and replaces that too", () => {
    const split = appendMileageDescription("Client visit", 100, { ratePence: 55, lowerRateMiles: 40, lowerRatePence: 25 });
    expect(split).toBe("Client visit (100 miles: 60 @ 55p/mi, 40 @ 25p/mi)");
    expect(
      appendMileageDescription(split, 100, { ratePence: 55, lowerRateMiles: 100, lowerRatePence: 25 }),
    ).toBe("Client visit (100 miles @ 25p/mi)");
  });
});
