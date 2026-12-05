import { describe, expect, it } from "vitest";
import {
  TODAY_KEY_PATTERN,
  TODAY_LIMIT,
  rankToday,
  scoreCandidate,
  whyNow,
  type TodayCandidate,
} from "@/lib/today/rank";

function item(key: string, over: Partial<TodayCandidate> = {}): TodayCandidate {
  return {
    key,
    kind: "bank",
    title: key,
    href: "/",
    actionLabel: "Go",
    dueInDays: null,
    amountPence: 0,
    minutes: 5,
    ...over,
  };
}

const keys = (items: { key: string }[]) => items.map((i) => i.key);

describe("the Today ranking", () => {
  it("never shows more than three items, however many are waiting or asked for", () => {
    const many = Array.from({ length: 10 }, (_, i) => item(`k${i}`, { dueInDays: i }));
    expect(rankToday(many)).toHaveLength(TODAY_LIMIT);
    expect(rankToday(many, new Set(), 10)).toHaveLength(3);
    expect(rankToday(many, new Set(), 1)).toHaveLength(1);
    expect(rankToday([])).toEqual([]);
  });

  it("puts overdue items before ones not yet due, and the longest late first", () => {
    const ranked = rankToday([
      item("soon", { kind: "deadline", dueInDays: 2 }),
      item("late3", { kind: "chase", dueInDays: -3 }),
      item("late20", { kind: "chase", dueInDays: -20 }),
      item("today", { kind: "deadline", dueInDays: 0 }),
    ]);
    expect(keys(ranked)).toEqual(["late20", "late3", "today"]);
  });

  it("stops counting lateness after a month, so money decides between very late items", () => {
    const small = item("small", { dueInDays: -90, amountPence: 10_000 });
    const big = item("big", { dueInDays: -40, amountPence: 500_000 });
    expect(keys(rankToday([small, big]))).toEqual(["big", "small"]);
  });

  it("weighs money and the size of a pile, but slowly", () => {
    expect(scoreCandidate(item("a", { amountPence: 1_000_000 }))).toBeGreaterThan(
      scoreCandidate(item("b", { amountPence: 100_000 })),
    );
    // Ten times the money is nowhere near ten times the score.
    expect(scoreCandidate(item("a", { amountPence: 1_000_000 }))).toBeLessThan(
      2 * scoreCandidate(item("b", { amountPence: 100_000 })),
    );
    expect(scoreCandidate(item("many", { count: 40 }))).toBeGreaterThan(
      scoreCandidate(item("few", { count: 4 })),
    );
  });

  it("a deadline a month away doesn't push out a large overdue invoice", () => {
    const ranked = rankToday([
      item("deadline", { kind: "deadline", dueInDays: 30, minutes: 30 }),
      item("chase", { kind: "chase", dueInDays: -12, amountPence: 120_000 }),
    ]);
    expect(ranked[0]!.key).toBe("chase");
  });

  it("breaks ties by the soonest due, then by key, so the order holds between visits", () => {
    const a = item("b-later", { dueInDays: 5 });
    const b = item("a-sooner", { dueInDays: 5 });
    expect(scoreCandidate(a)).toBe(scoreCandidate(b));
    expect(keys(rankToday([a, b]))).toEqual(["a-sooner", "b-later"]);
    expect(keys(rankToday([b, a]))).toEqual(["a-sooner", "b-later"]);

    // Same score, one with a date: the dated one first.
    const undated = item("undated", { dueInDays: null, amountPence: 0 });
    const dated = item("dated", { dueInDays: 30, amountPence: 0 });
    expect(scoreCandidate(undated)).toBe(scoreCandidate(dated));
    expect(keys(rankToday([undated, dated]))).toEqual(["dated", "undated"]);
  });

  it("leaves out snoozed items and lets the next one take their place", () => {
    const list = [
      item("one", { dueInDays: -5 }),
      item("two", { dueInDays: -4 }),
      item("three", { dueInDays: -3 }),
      item("four", { dueInDays: -2 }),
    ];
    expect(keys(rankToday(list, new Set(["two"])))).toEqual(["one", "three", "four"]);
  });

  it("only accepts the keys the list makes", () => {
    for (const ok of ["bank", "receipts", "chase:3f1e-a", "deadline:vat_return:2026-12-31", "reimburse:abc"]) {
      expect(TODAY_KEY_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of ["", "Bank", "chase:", "a:b:c:d", "x".repeat(20) + ":" + "y".repeat(81), "drop table"]) {
      expect(TODAY_KEY_PATTERN.test(bad), bad).toBe(false);
    }
  });
});

describe("why an item matters now", () => {
  it("calls an overdue invoice the biggest only when it is", () => {
    const big = item("chase:a", { kind: "chase", dueInDays: -12, amountPence: 120_000 });
    const small = item("chase:b", { kind: "chase", dueInDays: -1, amountPence: 5_000 });
    expect(whyNow(big, [big, small])).toBe(
      "It's 12 days late and it's the biggest overdue invoice still to chase. A short reminder is often all it takes.",
    );
    expect(whyNow(small, [big, small])).toBe("It's 1 day late. A short reminder is often all it takes.");
    // With only one, "biggest" says nothing.
    expect(whyNow(big, [big])).not.toContain("biggest");
  });

  it("compares only with overdue invoices still showing", () => {
    const big = item("chase:big", { kind: "chase", dueInDays: -3, amountPence: 900_000 });
    const mid = item("chase:mid", { kind: "chase", dueInDays: -10, amountPence: 50_000 });
    const small = item("chase:small", { kind: "chase", dueInDays: -2, amountPence: 1_000 });
    // With the bigger one hidden by Not now, the next is the biggest still to chase.
    const ranked = rankToday([big, mid, small], new Set(["chase:big"]));
    expect(ranked.find((r) => r.key === "chase:mid")!.why).toContain("biggest overdue invoice");
    // A bigger invoice that isn't late yet doesn't take the label away.
    const notLate = item("chase:soon", { kind: "chase", dueInDays: 2, amountPence: 900_000 });
    expect(whyNow(mid, [mid, small, notLate])).toContain("biggest overdue invoice");
  });

  it("never says a deadline is due in 0 days", () => {
    expect(whyNow(item("d", { kind: "deadline", dueInDays: null }), [])).not.toMatch(/due in/);
  });

  it("never says an invoice is 0 days late", () => {
    for (const dueInDays of [null, 0, 3]) {
      expect(whyNow(item("chase:c", { kind: "chase", dueInDays }), [])).not.toMatch(/\d+ days? late/);
    }
    expect(whyNow(item("chase:c", { kind: "chase", dueInDays: 0 }), [])).toBe("It's due today.");
  });

  it("says how a deadline stands", () => {
    expect(whyNow(item("d", { kind: "deadline", dueInDays: -2 }), [])).toBe(
      "It's 2 days overdue, so the sooner it's done the better.",
    );
    expect(whyNow(item("d", { kind: "deadline", dueInDays: 0 }), [])).toBe("It's due today.");
    expect(whyNow(item("d", { kind: "deadline", dueInDays: 9 }), [])).toMatch(/^It's due in 9 days\./);
  });

  it("gives the money at stake for bills and pay-backs", () => {
    expect(whyNow(item("m", { kind: "milestone", amountPence: 250_000 }), [])).toMatch(/^£2,500\.00 is ready to bill/);
    expect(whyNow(item("r", { kind: "reimbursement", amountPence: 4_500 }), [])).toMatch(/paid £45\.00/);
  });

  it("never claims an item is the most pressing, as Something else shows the ones below the top", () => {
    const kinds = ["chase", "deadline", "bank", "receipts", "milestone", "reimbursement"] as const;
    for (const kind of kinds) {
      for (const dueInDays of [-5, 0, 5, null]) {
        expect(whyNow(item("x", { kind, dueInDays, amountPence: 100 }), [])).not.toMatch(/most|top priority/i);
      }
    }
  });

  it("comes with every ranked item, so the button and the list agree", () => {
    const ranked = rankToday([item("bank", { count: 4, minutes: 4 }), item("receipts", { kind: "receipts", count: 2 })]);
    expect(ranked.every((r) => r.why.length > 0)).toBe(true);
    expect(ranked.find((r) => r.key === "bank")!.why).toContain("about 4 minutes");
  });
});
