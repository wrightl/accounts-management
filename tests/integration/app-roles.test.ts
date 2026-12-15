import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * drizzle/*_app_roles/migration.sql: the app's role reads and writes rows but can't
 * change the schema, and the emergency role can only read. Tables created
 * after the migration are covered by its default privileges.
 */
describe("database roles", () => {
  let client: PGlite;

  beforeAll(async () => {
    client = new PGlite();
    await client.exec("CREATE ROLE alfa_app; CREATE ROLE alfa_readonly;");
    await migrate(drizzle({ client }), { migrationsFolder: "drizzle" });
    await client.exec("CREATE TABLE later_table (id serial PRIMARY KEY, x int)");
  }, 60_000);

  afterAll(async () => {
    await client?.close();
  });

  async function asRole(role: string, sql: string): Promise<string | null> {
    try {
      await client.exec(`SET ROLE ${role}; ${sql};`);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    } finally {
      await client.exec("RESET ROLE");
    }
  }

  it("lets alfa_app read and write rows, including in later tables", async () => {
    expect(await asRole("alfa_app", "SELECT count(*) FROM companies")).toBeNull();
    expect(await asRole("alfa_app", "INSERT INTO later_table (x) VALUES (1)")).toBeNull();
    expect(await asRole("alfa_app", "UPDATE later_table SET x = 2")).toBeNull();
    expect(await asRole("alfa_app", "SELECT id FROM later_table FOR UPDATE")).toBeNull();
    expect(await asRole("alfa_app", "DELETE FROM later_table")).toBeNull();
  });

  it("stops alfa_app changing the schema", async () => {
    expect(await asRole("alfa_app", "DROP TABLE later_table")).toMatch(/owner/);
    expect(await asRole("alfa_app", "ALTER TABLE companies ADD COLUMN y int")).toMatch(/owner/);
    expect(await asRole("alfa_app", "CREATE TABLE z (id int)")).toMatch(/permission denied/);
    expect(await asRole("alfa_app", "TRUNCATE later_table")).toMatch(/permission denied/);
  });

  it("lets alfa_readonly only read", async () => {
    expect(await asRole("alfa_readonly", "SELECT count(*) FROM later_table")).toBeNull();
    expect(await asRole("alfa_readonly", "SELECT count(*) FROM companies")).toBeNull();
    expect(await asRole("alfa_readonly", "INSERT INTO later_table (x) VALUES (1)")).toMatch(
      /permission denied/,
    );
    expect(await asRole("alfa_readonly", "UPDATE companies SET name = name")).toMatch(
      /permission denied/,
    );
  });
});
