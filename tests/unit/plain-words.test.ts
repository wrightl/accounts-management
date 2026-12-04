import { describe, expect, it } from "vitest";
import { PLAIN_WORDS, glossaryEntries, lowerFirst, type PlainWordId } from "@/lib/plain-words";

describe("plain words", () => {
  it("gives every term both words, a meaning and why it matters", () => {
    for (const [id, word] of Object.entries(PLAIN_WORDS)) {
      expect(word.formal, id).not.toBe("");
      expect(word.plain, id).not.toBe("");
      expect(word.plain, id).not.toBe(word.formal);
      expect(word.meaning, id).toMatch(/\.$/);
      expect(word.why, id).toMatch(/\.$/);
    }
  });

  it("points each plural at a singular that exists", () => {
    for (const [id, word] of Object.entries(PLAIN_WORDS)) {
      const pluralOf = "pluralOf" in word ? word.pluralOf : undefined;
      if (pluralOf) expect(PLAIN_WORDS, id).toHaveProperty(pluralOf);
    }
  });

  it("lists each term once in the glossary, in alphabetical order", () => {
    const entries = glossaryEntries();
    const ids = entries.map((e) => e.id);
    expect(ids).toContain("dividend" satisfies PlainWordId);
    expect(ids).not.toContain("dividends" satisfies PlainWordId);
    const formal = entries.map((e) => e.formal);
    expect(formal).toEqual([...formal].sort((a, b) => a.localeCompare(b, "en-GB")));
  });

  it("lower-cases for mid-sentence use but leaves acronyms alone", () => {
    expect(lowerFirst("Money owed to you")).toBe("money owed to you");
    expect(lowerFirst("VAT (sales tax)")).toBe("VAT (sales tax)");
  });
});

describe("plain words in the sidebar", () => {
  it("fit the sidebar, which has room for about 20 characters", async () => {
    const { NAV_GROUPS, flattenNavItems } = await import("@/components/dashboard/nav");
    for (const item of flattenNavItems(NAV_GROUPS)) {
      if (!item.plainTerm) continue;
      const word: { plain: string; short?: string } = PLAIN_WORDS[item.plainTerm];
      expect((word.short ?? word.plain).length, item.label).toBeLessThanOrEqual(20);
    }
  });
});
