import { describe, expect, it } from "vitest";
import { homeClaimDate, homeClaimText, priceHomeClaim, type HomePosted } from "@/lib/expenses/home";

const TODAY = "2026-07-15";
const price = (fields: Partial<HomePosted>) =>
  priceHomeClaim({ basis: "hours", month: "2026-06", hours: null, weeks: null, ...fields }, TODAY);
const pence = (fields: Partial<HomePosted>) => {
  const r = price(fields);
  return r.ok ? r.amountPence : Object.keys(r.fieldErrors)[0];
};

describe("the use of home flat rate", () => {
  it("goes by the hours worked at home for a sole trader", () => {
    const amounts = [24, 25, 50, 51, 100, 101, 744, 745, 30.5, null].map((hours) => pence({ hours }));
    expect(amounts).toEqual([
      "homeHours", 1_000, 1_000, 1_800, 1_800, 2_600, 2_600, "homeHours", "homeHours", "homeHours",
    ]);
  });

  it("is £6 a week or £26 a month for a company, never more than the month", () => {
    expect([1, 4].map((weeks) => pence({ basis: "weeks", weeks }))).toEqual([600, 2_400]);
    expect([null, 0, 5].map((weeks) => pence({ basis: "weeks", weeks }))).toEqual(Array(3).fill("homeWeeks"));
    expect(pence({ basis: "month" })).toBe(2_600);
  });

  it("needs a month that has started, and that the rate covers", () => {
    expect(pence({ hours: 30, month: "2026-07" })).toBe(1_000);
    expect(pence({ hours: 30, month: "2026-08" })).toBe("homeMonth");
    expect(pence({ hours: 30, month: "2026-13" })).toBe("homeMonth");
    expect(pence({ hours: 30, month: "" })).toBe("homeMonth");
    expect(pence({ basis: "month", month: "2020-04" })).toBe("homeMonth");
  });

  it("is dated the last day of its month, or today while it is still running", () => {
    expect(homeClaimDate("2026-06", TODAY)).toBe("2026-06-30");
    expect(homeClaimDate("2028-02-01", "2028-03-01")).toBe("2028-02-29");
    expect(homeClaimDate("2026-07", TODAY)).toBe(TODAY);
  });

  it("reads as the month and what was claimed", () => {
    const month = "2026-06-01";
    expect(homeClaimText({ month, hours: 60, weeks: null })).toBe("June 2026, 60 hours");
    expect(homeClaimText({ month, hours: null, weeks: 1 })).toBe("June 2026, 1 week");
    expect(homeClaimText({ month, hours: null, weeks: null })).toBe("June 2026, whole month");
  });
});
