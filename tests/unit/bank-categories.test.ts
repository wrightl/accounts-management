import { describe, it, expect } from "vitest";
import {
  bankCategoryOptionGroups,
  bankCategorySelectOptions,
  builtinBankCategory,
  formatBankCategory,
  isKnownBankCategory,
  isSelectableBankCategory,
  BANK_SPENDING_CATEGORIES,
  STARLING_CATEGORY_MAP,
} from "@/lib/bank/categories";

describe("bank categories", () => {
  it("knows the shared categories by their exact name", () => {
    expect(isKnownBankCategory("Travel")).toBe(true);
    expect(isKnownBankCategory("SOFTWARE_AND_SUBSCRIPTIONS")).toBe(false);
    expect(isKnownBankCategory("MY_OWN_LABEL")).toBe(false);
  });

  it("maps Starling's labels and old meal names onto the shared list", () => {
    expect(builtinBankCategory("SOFTWARE_AND_SUBSCRIPTIONS")).toBe("Software");
    expect(builtinBankCategory("FOOD_AND_DRINK")).toBe("Subsistence");
    expect(builtinBankCategory("BUSINESS_ENTERTAINMENT")).toBe("Client entertainment");
    expect(builtinBankCategory("WORKPLACE")).toBe("Rent and rates");
    expect(builtinBankCategory("Meals")).toBe("Subsistence");
    expect(builtinBankCategory("food & drink")).toBe("Subsistence");
    expect(builtinBankCategory("insurance")).toBe("Insurance");
  });

  it("drops Starling's Revenue label, as income isn't a spending category", () => {
    expect(builtinBankCategory("REVENUE")).toBeNull();
  });

  it("treats anything else as the business's own label", () => {
    expect(builtinBankCategory("Client hospitality")).toBeUndefined();
  });

  it("maps every Starling label to a bank category or to nothing", () => {
    for (const value of Object.values(STARLING_CATEGORY_MAP)) {
      if (value !== null) expect(BANK_SPENDING_CATEGORIES).toContain(value);
    }
  });

  it("leaves expense-only categories out of the bank list", () => {
    expect(BANK_SPENDING_CATEGORIES).not.toContain("Mileage");
    expect(BANK_SPENDING_CATEGORIES).not.toContain("Use of home");
    expect(BANK_SPENDING_CATEGORIES).toContain("Tax payments");
  });

  it("formats values with the shared name", () => {
    expect(formatBankCategory("SOFTWARE_AND_SUBSCRIPTIONS")).toBe("Software");
    expect(formatBankCategory("subsistence")).toBe("Subsistence");
  });

  it("returns em dash for empty values", () => {
    expect(formatBankCategory(null)).toBe("—");
    expect(formatBankCategory("")).toBe("—");
  });

  it("passes through custom category labels unchanged", () => {
    expect(formatBankCategory("Client hospitality")).toBe("Client hospitality");
  });

  it("recognises catalogued custom categories as selectable", () => {
    expect(isSelectableBankCategory("Client hospitality", ["Client hospitality"])).toBe(true);
    expect(isSelectableBankCategory("client hospitality", ["Client hospitality"])).toBe(true);
    expect(isSelectableBankCategory("Unknown", ["Client hospitality"])).toBe(false);
    expect(isSelectableBankCategory("Travel", [])).toBe(true);
  });

  it("merges built-in and custom options for dropdowns, once each", () => {
    const options = bankCategorySelectOptions(["Client hospitality", "travel"]);
    expect(options.map((o) => o.value)).toContain("Travel");
    expect(options.map((o) => o.value)).toContain("Client hospitality");
    expect(options.filter((o) => o.value.toLowerCase() === "travel")).toHaveLength(1);
  });

  it("groups the pickers by HMRC area, with the business's own last", () => {
    const groups = bankCategoryOptionGroups(["Client hospitality"]);
    expect(groups[0]?.group).toBe("Cost of sales");
    expect(groups.at(-1)).toEqual({
      group: "Your own categories",
      options: [expect.objectContaining({ value: "Client hospitality" })],
    });
  });
});
