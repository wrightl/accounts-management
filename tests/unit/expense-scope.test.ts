import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disallowEffects } from "@/lib/expenses/disallow-rules";

describe("which expenses count as a cost", () => {
  // Leaving out only pending ones would count claims marked as not allowed.
  it("is never decided by leaving out pending expenses alone", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join("src", f));
    const found = files.filter((f) => /ne\(\s*expenses\.status,\s*["']pending["']\s*\)/.test(readFileSync(f, "utf8")));
    // The accountant pack still loads those claims, to list them on their own.
    expect(found).toEqual([join("src", "lib", "accountant", "record-scope.ts")]);
  });
});

describe("what marking a claim as not allowed will change", () => {
  const claim = { status: "reimbursed" as const, spentAt: "2025-06-01", amountPence: 10_000, paidByName: "Sam" };

  it("adds up by person, and separates paid back from still owed", () => {
    expect(
      disallowEffects(
        [claim, { ...claim, amountPence: 5_000 }, { ...claim, status: "reimbursable", paidByName: "Jo" }],
        null,
      ),
    ).toEqual([
      "Sam was paid back £150.00, and will now owe it to the company.",
      "The company will no longer owe Jo £100.00.",
    ]);
  });

  it("says when the opening balances already cover it", () => {
    expect(disallowEffects([claim], "2025-06-01")).toEqual([
      "Your opening balances already cover £100.00 of this, so it won't change today's director's loan balances.",
    ]);
    expect(disallowEffects([claim], "2025-05-31")).toHaveLength(1);
    expect(disallowEffects([claim], "2025-05-31")[0]).toContain("will now owe it");
  });
});
