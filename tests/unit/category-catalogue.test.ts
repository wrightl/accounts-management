import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATEGORY_CATALOGUE, CATEGORY_GROUPS, categoryOptionGroups, findCategory } from "@/lib/categories/catalogue";
import { EXPENSE_CATEGORIES } from "@/lib/expenses/categories";
import { BANK_SPENDING_CATEGORIES } from "@/lib/bank/categories";
import { DEFAULT_CATEGORY_MAPPING, HMRC_EXPENSE_LINES, UNCATEGORISED } from "@/lib/income-tax/categories";

describe("the shared category list", () => {
  it("has each name once, whatever the case", () => {
    const names = CATEGORY_CATALOGUE.map((c) => c.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it("finds a category whatever the case", () => {
    expect(findCategory("client ENTERTAINMENT")?.name).toBe("Client entertainment");
    expect(findCategory("Meals")).toBeUndefined();
  });

  it("puts every expense category on one of HMRC's lines, by default", () => {
    for (const name of EXPENSE_CATEGORIES) {
      expect(HMRC_EXPENSE_LINES).toContain(DEFAULT_CATEGORY_MAPPING[name]?.line);
    }
    expect(Object.keys(DEFAULT_CATEGORY_MAPPING).sort()).toEqual([...EXPENSE_CATEGORIES, UNCATEGORISED].sort());
  });

  it("marks client entertainment as not allowable and asks about mixed-use categories", () => {
    expect(DEFAULT_CATEGORY_MAPPING["Client entertainment"]).toMatchObject({
      line: "businessEntertainmentCosts",
      disallowable: true,
    });
    expect(DEFAULT_CATEGORY_MAPPING["Vehicle and fuel"]?.check).toBeTruthy();
    expect(DEFAULT_CATEGORY_MAPPING["Office"]?.check).toBeFalsy();
  });

  it("keeps expense-only and bank-only categories where they belong", () => {
    expect(EXPENSE_CATEGORIES).toContain("Mileage");
    expect(EXPENSE_CATEGORIES).not.toContain("Tax payments");
    expect(BANK_SPENDING_CATEGORIES).toContain("Tax payments");
    expect(BANK_SPENDING_CATEGORIES).not.toContain("Mileage");
  });

  it("gives pickers every category once, in the groups' order", () => {
    const groups = categoryOptionGroups("expense");
    expect(groups.map((g) => g.group)).toEqual(CATEGORY_GROUPS.filter((g) => groups.some((x) => x.group === g)));
    expect(groups.flatMap((g) => g.options.map((o) => o.value)).sort()).toEqual([...EXPENSE_CATEGORIES].sort());
  });

  it("matches the database's list of allowed expense categories", () => {
    const schema = readFileSync(new URL("../../src/db/schema.ts", import.meta.url), "utf8");
    const check = schema.slice(schema.indexOf('"expenses_category_known"'));
    const start = check.indexOf("in (");
    const listed = check.slice(start, check.indexOf(")", start)).match(/'([^']+)'/g)!.map((s) => s.slice(1, -1));
    expect(listed).toEqual([...EXPENSE_CATEGORIES]);
  });
});
