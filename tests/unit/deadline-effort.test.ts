import { describe, expect, it } from "vitest";
import { DEADLINE_KINDS } from "@/lib/deadlines/calc";
import { DEADLINE_EFFORT, effortLabel, nextMonday, reminderText, shortDay, startByDate } from "@/lib/deadlines/effort";
import {
  DEFAULT_REMINDER_STEPS,
  parseReminderSteps,
  remindToday,
  reminderDayLabel,
} from "@/lib/deadlines/reminder-steps";
import { buildIcsCalendar, escapeIcsText, foldIcsLine } from "@/lib/calendar/ics";

describe("how long a deadline takes and when to start", () => {
  it("has a time and a lead for every kind of deadline", () => {
    for (const kind of DEADLINE_KINDS) {
      expect(DEADLINE_EFFORT[kind].minutes).toBeGreaterThan(0);
      expect(startByDate(kind, "2026-06-30") < "2026-06-30").toBe(true);
    }
  });

  it("gives the plan's example: a VAT return due Sat 7 Feb starts by Mon 2 Feb", () => {
    expect(startByDate("vat_return", "2026-02-07")).toBe("2026-02-02");
    expect(reminderText(
      { kind: "vat_return", label: "VAT return and payment", dueDate: "2026-02-07", period: null },
      "2026-01-24",
    )).toEqual({
      title: "VAT return and payment due Sat 7 Feb",
      body: "It takes about 30 minutes. Start by Mon 2 Feb.",
    });
  });

  it("moves a start day at the weekend back to the Friday", () => {
    // Due Wed 11 Feb 2026: 5 days before is Fri 6 Feb, kept.
    expect(startByDate("vat_return", "2026-02-11")).toBe("2026-02-06");
    // Due Thu 12 Feb: 5 days before is Sat 7 Feb, so Fri 6 Feb.
    expect(startByDate("vat_return", "2026-02-12")).toBe("2026-02-06");
    // Due Fri 13 Feb: 5 days before is Sun 8 Feb, so Fri 6 Feb.
    expect(startByDate("vat_return", "2026-02-13")).toBe("2026-02-06");
  });

  it("says start today, or now, once the start day has come or gone", () => {
    const d = { kind: "vat_return" as const, label: "VAT return", dueDate: "2026-02-07", period: "Quarter ended 31 December 2025" };
    expect(reminderText(d, "2026-02-02").body).toBe("It takes about 30 minutes. Start today. Quarter ended 31 December 2025");
    expect(reminderText(d, "2026-02-04").body).toMatch(/Best to start now\./);
    expect(reminderText(d, "2026-02-07")).toMatchObject({ title: "VAT return due today" });
  });

  it("writes hours and the year when it differs", () => {
    expect(effortLabel("ct600")).toBe("about 2 hours");
    expect(effortLabel("annual_accounts")).toBe("about 3 hours");
    expect(shortDay("2027-01-31", "2026-12-20")).toBe("Sun 31 Jan 2027");
  });

  it("finds next Monday, a week on from a Monday", () => {
    expect(nextMonday("2026-12-05")).toBe("2026-12-07");
    expect(nextMonday("2026-12-07")).toBe("2026-12-14");
    expect(nextMonday("2026-12-13")).toBe("2026-12-14");
  });
});

describe("when someone is reminded", () => {
  const base = { steps: DEFAULT_REMINDER_STEPS, startBy: "2026-02-02", today: "2026-01-24" };

  it("reminds on the chosen days and the start-by day", () => {
    expect(remindToday({ ...base, daysLeft: 14 })).toBe(true);
    expect(remindToday({ ...base, daysLeft: 13 })).toBe(false);
    expect(remindToday({ ...base, daysLeft: 5, today: "2026-02-02" })).toBe(true);
    expect(remindToday({ ...base, daysLeft: 5, today: "2026-02-02", steps: { days: [14], startBy: false } })).toBe(false);
    expect(remindToday({ ...base, daysLeft: -1 })).toBe(false);
  });

  it("holds reminders back until a snooze's day, then reminds that day", () => {
    expect(remindToday({ ...base, daysLeft: 14, snoozedUntil: "2026-01-26" })).toBe(false);
    expect(remindToday({ ...base, daysLeft: 12, today: "2026-01-26", snoozedUntil: "2026-01-26" })).toBe(true);
  });

  it("reads stored choices, falling back to the defaults", () => {
    expect(parseReminderSteps(null)).toEqual(DEFAULT_REMINDER_STEPS);
    expect(parseReminderSteps({ days: "14" })).toEqual(DEFAULT_REMINDER_STEPS);
    expect(parseReminderSteps({ days: [0, 99, 7], startBy: false })).toEqual({ days: [7, 0], startBy: false });
    expect(reminderDayLabel(0)).toBe("On the day");
    expect(reminderDayLabel(1)).toBe("1 day before");
  });
});

describe("the calendar file", () => {
  it("escapes text and folds long lines at 75 octets", () => {
    expect(escapeIcsText("a, b; c\\d\ne")).toBe("a\\, b\\; c\\\\d\\ne");
    const long = `SUMMARY:${"é".repeat(60)}`;
    const folded = foldIcsLine(long);
    for (const part of folded.split("\r\n")) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n").map((p, i) => (i === 0 ? p : p.slice(1))).join("")).toBe(long);
  });

  it("writes all-day events with CRLF line ends", () => {
    const ics = buildIcsCalendar({
      name: "Acme deadlines",
      now: new Date("2026-12-06T10:00:00.000Z"),
      events: [{ uid: "due-x@alfa", date: "2027-02-07", summary: "Due: VAT return", description: "Takes about 30 minutes." }],
    });
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
    expect(ics).toContain("DTSTART;VALUE=DATE:20270207\r\nDTEND;VALUE=DATE:20270208");
    expect(ics).toContain("DTSTAMP:20261206T100000Z");
    expect(ics).toContain("X-WR-CALNAME:Acme deadlines");
  });
});
