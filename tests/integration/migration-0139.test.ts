import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const BREAKPOINT = "--> statement-breakpoint";
const journal = JSON.parse(readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8")) as {
  entries: { idx: number; tag: string }[];
};
const sqlOf = (tag: string) => readFileSync(join(process.cwd(), "drizzle", `${tag}.sql`), "utf8");
const preview = readFileSync(join(process.cwd(), "scripts/sql/category-changes-preview.sql"), "utf8");

let client: PGlite;

/** A database as production is before this migration: every earlier migration, and none after. */
beforeEach(async () => {
  client = new PGlite();
  for (const { idx, tag } of journal.entries) {
    if (idx >= 139) break;
    for (const statement of sqlOf(tag).split(BREAKPOINT)) await client.exec(statement);
  }
});

afterEach(async () => {
  await client.close();
});

const runMigration = () =>
  // In one transaction, as the migrator runs it.
  client.transaction(async (tx) => {
    for (const statement of sqlOf("0139_shared_categories").split(BREAKPOINT)) await tx.exec(statement);
  });

const C1 = "00000000-0000-0000-0000-000000000001";
const C2 = "00000000-0000-0000-0000-000000000002";
const A1 = "00000000-0000-0000-0000-0000000000a1";
const A2 = "00000000-0000-0000-0000-0000000000a2";

/** Data as people saved it under the old lists: Starling's labels, Meals, and duplicates of built-ins. */
async function seedOldData() {
  await client.exec(`
    insert into companies (id, name, legal_name, entity_type, slug) values
      ('${C1}', 'Sole Co', 'Sole Co', 'sole_trader', 'sole'),
      ('${C2}', 'Ltd Co', 'Ltd Co', 'limited_company', 'ltd');
    insert into bank_accounts (id, company_id, name, provider) values
      ('${A1}', '${C1}', 'Main', 'starling'), ('${A2}', '${C2}', 'Main', 'starling');
    insert into bank_transactions (bank_account_id, external_id, booked_at, amount_pence, counterparty, spending_category, suggested_category, suggested_category_reason, suggested_category_source) values
      ('${A1}', '1', '2026-05-01', -100, 'Aviva', 'INSURANCE', null, null, null),
      ('${A1}', '2', '2026-05-01', -100, 'Pret', 'FOOD_AND_DRINK', null, null, null),
      ('${A1}', '3', '2026-05-01', 100, 'Client', 'REVENUE', null, null, null),
      ('${A1}', '4', '2026-05-01', -100, 'Shop', 'insurance', null, null, null),
      ('${A1}', '5', '2026-05-01', -100, 'Cafe', 'Meals', null, null, null),
      ('${A1}', '6', '2026-05-01', -100, 'Adobe', null, 'SOFTWARE_AND_SUBSCRIPTIONS', 'r', 'ai'),
      ('${A1}', '7', '2026-05-01', -100, 'X', null, 'REVENUE', 'r', 'ai'),
      ('${A1}', '8', '2026-05-01', -100, 'Y', 'Coffee', null, null, null),
      ('${A2}', '9', '2026-05-01', -100, 'HMRC', 'TAX', null, null, null),
      ('${A1}', '10', '2026-05-01', -100, 'Figma', null, 'software', 'r', 'history'),
      ('${A1}', '11', '2026-05-01', -100, 'Greggs', null, 'meals', 'r', 'history');
    insert into category_rules (company_id, payee_key, payee_label, category) values
      ('${C1}', 'aviva', 'Aviva', 'INSURANCE'), ('${C1}', 'pret', 'Pret', 'food & drink'),
      ('${C2}', 'client', 'Client', 'REVENUE'), ('${C2}', 'none', 'None', null),
      ('${C1}', 'adobe', 'Adobe', 'software');
    insert into bank_spending_categories (company_id, name) values ('${C1}', 'insurance'), ('${C1}', 'Meals'), ('${C1}', 'Coffee');
    insert into itsa_category_mappings (company_id, category, line, disallowable) values
      ('${C1}', 'Meals', 'businessEntertainmentCosts', true), ('${C1}', 'Office', 'adminCosts', false),
      ('${C1}', 'Travel', 'otherExpenses', false), ('${C2}', 'Travel', 'otherExpenses', false),
      ('${C2}', 'Meals', 'businessEntertainmentCosts', true);
    insert into expenses (company_id, description, category, spent_at, amount_pence, tax_code) values
      ('${C1}', 'Lunch', 'Meals', '2026-05-01', 1000, 'outside_scope'),
      ('${C1}', 'Laptop', 'Equipment', '2026-05-01', 90000, 'outside_scope'),
      ('${C1}', 'Nothing', null, '2026-05-01', 100, 'outside_scope');
    insert into expenses (company_id, description, category, spent_at, amount_pence, tax_code, mileage_miles, mileage_rate_pence) values
      ('${C1}', 'Drive', 'Travel', '2026-05-01', 5500, 'outside_scope', 100, 55),
      ('${C2}', 'Drive 2', null, '2026-05-01', 550, 'outside_scope', 10, 55);
  `);
}

const pick = async (sql: string) => (await client.query<Record<string, unknown>>(sql)).rows;
const byKey = (rows: Record<string, unknown>[], key: string, value: string) =>
  Object.fromEntries(rows.map((r) => [r[key], r[value]]));

describe("migration 0139", () => {
  it("moves expenses, bank payments, rules and HMRC choices onto the shared list", async () => {
    await seedOldData();
    await runMigration();

    expect(byKey(await pick("select description, category from expenses"), "description", "category")).toEqual({
      Lunch: "Subsistence",
      Laptop: "Equipment",
      Nothing: null,
      Drive: "Mileage",
      "Drive 2": "Mileage",
    });
    expect(
      byKey(await pick("select external_id, spending_category from bank_transactions"), "external_id", "spending_category"),
    ).toEqual({
      "1": "Insurance",
      "2": "Subsistence",
      "3": null,
      "4": "Insurance",
      "5": "Subsistence",
      "6": null,
      "7": null,
      "8": "Coffee",
      "9": "Tax payments",
      "10": null,
      "11": null,
    });
    expect(
      await pick("select external_id, suggested_category, suggested_category_reason from bank_transactions where external_id in ('6', '7', '10', '11') order by external_id"),
    ).toEqual([
      { external_id: "10", suggested_category: "Software", suggested_category_reason: "r" },
      { external_id: "11", suggested_category: "Subsistence", suggested_category_reason: "r" },
      { external_id: "6", suggested_category: "Software", suggested_category_reason: "r" },
      { external_id: "7", suggested_category: null, suggested_category_reason: null },
    ]);
    expect(byKey(await pick("select payee_key, category from category_rules"), "payee_key", "category")).toEqual({
      aviva: "Insurance",
      pret: "Subsistence",
      none: null,
      adobe: "Software",
    });
    expect((await pick("select name from bank_spending_categories")).map((r) => r.name)).toEqual(["Coffee"]);
    // The company's choice for Meals now applies to Subsistence, where its Meals expenses went,
    // so its quarterly figures are the same as before.
    expect(await pick("select company_id, category, line, disallowable from itsa_category_mappings order by company_id, category")).toEqual([
      { company_id: C1, category: "Mileage", line: "otherExpenses", disallowable: false },
      { company_id: C1, category: "Office", line: "adminCosts", disallowable: false },
      { company_id: C1, category: "Subsistence", line: "businessEntertainmentCosts", disallowable: true },
      { company_id: C1, category: "Travel", line: "otherExpenses", disallowable: false },
      // Ltd Co's mileage claim had no category, so its Travel choice never applied to it,
      // and it had no Meals expenses, so its Meals choice isn't carried to Subsistence.
      { company_id: C2, category: "Travel", line: "otherExpenses", disallowable: false },
    ]);
  });

  it("keeps a Subsistence choice the company already has over its Meals one", async () => {
    await seedOldData();
    await client.exec(
      `insert into itsa_category_mappings (company_id, category, line, disallowable) values ('${C1}', 'Subsistence', 'carVanTravelExpenses', false)`,
    );
    await runMigration();
    expect(await pick("select category, line, disallowable from itsa_category_mappings where category in ('Meals', 'Subsistence')")).toEqual([
      { category: "Subsistence", line: "carVanTravelExpenses", disallowable: false },
    ]);
  });

  it("refuses Meals once it has run", async () => {
    await runMigration();
    await client.exec(`insert into companies (id, name, legal_name, entity_type, slug) values ('${C1}', 'A', 'A', 'sole_trader', 'a')`);
    await expect(
      client.exec(`insert into expenses (company_id, description, category, spent_at, amount_pence, tax_code) values ('${C1}', 'x', 'Meals', '2026-05-01', 1, 'outside_scope')`),
    ).rejects.toThrow(/expenses_category_known/);
  });

  it("does the same as the preview query says it will", async () => {
    await seedOldData();
    const results = await client.exec(preview);
    const choices = results
      .flatMap((r) => r.rows as Record<string, unknown>[])
      .filter((r) => r.section === "2 detail" && r.record_table === "itsa_category_mappings")
      .map((r) => [r.record_label, String(r.effect).split(":")[0]]);
    expect(choices).toEqual(
      expect.arrayContaining([
        ["Travel", "Carried over to Mileage"],
        ["Meals", "Carried over to Subsistence"],
        ["Meals", "Deleted"],
      ]),
    );
    expect(choices).toHaveLength(3);
    // A mileage claim that wasn't in Travel changes HMRC line, and the preview says so.
    const claims = results
      .flatMap((r) => r.rows as Record<string, unknown>[])
      .filter((r) => r.section === "2 detail" && r.new_value === "Mileage")
      .map((r) => [String(r.record_label).replace(/^EXP-\d+ /, ""), String(r.effect).startsWith("FIGURES CHANGE")]);
    expect(claims).toEqual(expect.arrayContaining([["Drive", false], ["Drive 2", true]]));
    const detail = results
      .flatMap((r) => r.rows as Record<string, unknown>[])
      .filter((r) => r.section === "2 detail" && r.record_table !== "itsa_category_mappings");
    await runMigration();

    for (const r of detail) {
      const table = String(r.record_table);
      const column =
        table === "expenses" ? "category"
        : table === "bank_transactions" ? (String(r.area).includes("suggestion") ? "suggested_category" : "spending_category")
        : table === "category_rules" ? "category"
        : null;
      if (table === "bank_spending_categories") {
        expect(await pick(`select 1 from bank_spending_categories where id = '${r.record_id}'`)).toHaveLength(0);
        continue;
      }
      if (!column) continue;
      const rows = await pick(`select ${column} as value from ${table} where id = '${r.record_id}'`);
      if (r.new_value === null) {
        // A rule that would categorise nothing is removed; anything else is cleared.
        if (rows.length > 0) expect(rows[0]!.value).toBeNull();
      } else {
        expect(rows[0]?.value).toBe(r.new_value);
      }
    }
    expect(detail.length).toBeGreaterThan(10);
  });

  it("changes nothing more when run again", async () => {
    await seedOldData();
    await runMigration();
    const snapshot = async () =>
      JSON.stringify([
        await pick("select * from expenses order by id"),
        await pick("select id, spending_category, suggested_category from bank_transactions order by id"),
        await pick("select * from category_rules order by id"),
        await pick("select * from itsa_category_mappings order by category"),
        await pick("select * from bank_spending_categories order by id"),
      ]);
    const before = await snapshot();
    await runMigration();
    expect(await snapshot()).toBe(before);
  });
});
