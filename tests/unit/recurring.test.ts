import { describe, it, expect } from "vitest";
import {
  canonicalAnchorMonth,
  computeNextRunOn,
  describeSchedule,
  generatedThisPeriod,
  isRecurringExhausted,
  isScheduledMonth,
  shouldDisableAfterGenerate,
  type RecurringCadence,
} from "@/lib/invoices/recurring";

const QUARTERLY_FROM_APRIL: RecurringCadence = { frequency: "quarterly", anchorMonth: 4 };
const YEARLY_IN_MARCH: RecurringCadence = { frequency: "yearly", anchorMonth: 3 };

describe("computeNextRunOn", () => {
  it("returns this month when today is on or before the day and not yet generated", () => {
    expect(computeNextRunOn(15, "2026-03-10", null)).toBe("2026-03-15");
    expect(computeNextRunOn(15, "2026-03-15", null)).toBe("2026-03-15");
  });

  it("advances to next month when today is after the day", () => {
    expect(computeNextRunOn(15, "2026-03-16", null)).toBe("2026-04-15");
  });

  it("advances to next month when already generated this month", () => {
    expect(
      computeNextRunOn(15, "2026-03-10", new Date("2026-03-01T12:00:00Z")),
    ).toBe("2026-04-15");
  });

  it("rolls year at December", () => {
    expect(computeNextRunOn(1, "2026-12-15", null)).toBe("2027-01-01");
  });
});

describe("isRecurringExhausted", () => {
  it("stops when endsOn is before today", () => {
    expect(
      isRecurringExhausted({
        today: "2026-03-15",
        endsOn: "2026-03-01",
        maxOccurrences: null,
        occurrenceCount: 0,
      }),
    ).toBe(true);
  });

  it("stops when occurrence count reaches max", () => {
    expect(
      isRecurringExhausted({
        today: "2026-03-15",
        endsOn: null,
        maxOccurrences: 3,
        occurrenceCount: 3,
      }),
    ).toBe(true);
  });

  it("allows generation when within limits", () => {
    expect(
      isRecurringExhausted({
        today: "2026-03-15",
        endsOn: "2026-12-31",
        maxOccurrences: 12,
        occurrenceCount: 2,
      }),
    ).toBe(false);
  });
});

describe("shouldDisableAfterGenerate", () => {
  it("disables when max occurrences reached", () => {
    expect(
      shouldDisableAfterGenerate({
        nextRunOn: "2026-04-15",
        endsOn: null,
        maxOccurrences: 1,
        occurrenceCount: 1,
      }),
    ).toBe(true);
  });

  it("disables when next run is after endsOn", () => {
    expect(
      shouldDisableAfterGenerate({
        nextRunOn: "2026-04-15",
        endsOn: "2026-03-31",
        maxOccurrences: null,
        occurrenceCount: 1,
      }),
    ).toBe(true);
  });
});

describe("quarterly and yearly schedules", () => {
  it("runs quarterly in the anchor month and every third month from it", () => {
    const months = ["2026-01-05", "2026-04-05", "2026-07-05", "2026-10-05"];
    for (const m of months) expect(isScheduledMonth(m, QUARTERLY_FROM_APRIL)).toBe(true);
    for (const m of ["2026-02-05", "2026-03-05", "2026-05-05", "2026-12-05"]) {
      expect(isScheduledMonth(m, QUARTERLY_FROM_APRIL)).toBe(false);
    }
  });

  it("runs yearly only in the anchor month", () => {
    expect(isScheduledMonth("2027-03-01", YEARLY_IN_MARCH)).toBe(true);
    expect(isScheduledMonth("2027-04-01", YEARLY_IN_MARCH)).toBe(false);
  });

  it("finds the next scheduled month for a quarterly schedule", () => {
    expect(computeNextRunOn(1, "2026-02-10", null, QUARTERLY_FROM_APRIL)).toBe("2026-04-01");
    expect(computeNextRunOn(15, "2026-04-10", null, QUARTERLY_FROM_APRIL)).toBe("2026-04-15");
    expect(computeNextRunOn(1, "2026-11-20", null, QUARTERLY_FROM_APRIL)).toBe("2027-01-01");
  });

  it("skips a period that already has an invoice", () => {
    // Generated early with Generate now in May; the April quarter is done.
    expect(
      computeNextRunOn(15, "2026-05-02", new Date("2026-05-01T12:00:00Z"), QUARTERLY_FROM_APRIL),
    ).toBe("2026-07-15");
    expect(
      computeNextRunOn(1, "2026-03-01", new Date("2026-03-01T12:00:00Z"), YEARLY_IN_MARCH),
    ).toBe("2027-03-01");
  });

  it("finds next year's month for a yearly schedule whose month has passed", () => {
    expect(computeNextRunOn(1, "2026-12-06", null, YEARLY_IN_MARCH)).toBe("2027-03-01");
  });

  it("treats the whole quarter or year as one period", () => {
    const may = new Date("2026-05-20T12:00:00Z");
    expect(generatedThisPeriod("2026-06-30", may, QUARTERLY_FROM_APRIL)).toBe(true);
    expect(generatedThisPeriod("2026-07-01", may, QUARTERLY_FROM_APRIL)).toBe(false);
    expect(generatedThisPeriod("2027-02-28", new Date("2026-03-01T12:00:00Z"), YEARLY_IN_MARCH)).toBe(true);
    expect(generatedThisPeriod("2027-03-01", new Date("2026-03-01T12:00:00Z"), YEARLY_IN_MARCH)).toBe(false);
  });

  it("keeps monthly periods to the calendar month", () => {
    expect(generatedThisPeriod("2026-03-31", new Date("2026-03-01T12:00:00Z"))).toBe(true);
    expect(generatedThisPeriod("2026-04-01", new Date("2026-03-01T12:00:00Z"))).toBe(false);
  });

  it("describes each schedule in plain words", () => {
    expect(describeSchedule(1, { frequency: "monthly", anchorMonth: null })).toBe("On the 1st of each month");
    expect(describeSchedule(15, QUARTERLY_FROM_APRIL)).toBe(
      "On the 15th of January, April, July and October",
    );
    expect(describeSchedule(22, YEARLY_IN_MARCH)).toBe("On the 22nd of March each year");
  });
});

describe("the months a quarterly schedule runs in", () => {
  it("stores any of a quarter's months as the earliest in the year", () => {
    expect(canonicalAnchorMonth("quarterly", 4)).toBe(1);
    expect(canonicalAnchorMonth("quarterly", 11)).toBe(2);
    expect(canonicalAnchorMonth("quarterly", 12)).toBe(3);
    expect(canonicalAnchorMonth("yearly", 11)).toBe(11);
    expect(canonicalAnchorMonth("monthly", 4)).toBeNull();
  });

  it("runs in January when April's months are picked in December", () => {
    const april = { frequency: "quarterly" as const, anchorMonth: 4 };
    expect(computeNextRunOn(15, "2026-12-10", null, april)).toBe("2027-01-15");
    expect(computeNextRunOn(15, "2026-12-10", null, { ...april, anchorMonth: 1 })).toBe("2027-01-15");
  });
});
