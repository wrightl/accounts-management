import { describe, expect, it, vi } from "vitest";

vi.mock("@/actions/category-rules", () => ({}));

const { categoryRuleQuestion } = await import("@/components/bank/category-rule-offer");

const base = {
  transactionId: "t",
  payeeLabel: "Adobe",
  category: "software",
  categoryLabel: "Software",
  otherCount: 0,
  lockedCount: 0,
  replaces: null,
};

describe("the rule question", () => {
  it("says how many other payments change and which stay locked", () => {
    expect(categoryRuleQuestion({ ...base, otherCount: 6, lockedCount: 1 })).toEqual({
      question: "Always put payments to Adobe in Software?",
      detail: "This also changes 6 other payments. 1 payment in a locked period stays as it is.",
    });
  });

  it("handles several locked payments", () => {
    expect(categoryRuleQuestion({ ...base, lockedCount: 3 }).detail).toBe(
      "3 payments in a locked period stay as they are.",
    );
  });

  it("says what happens when nothing else changes now", () => {
    expect(categoryRuleQuestion(base).detail).toBe("New payments to them will be put there for you.");
    expect(categoryRuleQuestion({ ...base, otherCount: 1, replaces: "office" }).detail).toBe(
      "This also changes 1 other payment. This replaces your earlier rule for this payee.",
    );
  });
});
