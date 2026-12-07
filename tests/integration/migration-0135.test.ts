import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const BREAKPOINT = "--> statement-breakpoint";
const journal = JSON.parse(readFileSync(join(process.cwd(), "drizzle/meta/_journal.json"), "utf8")) as {
  entries: { idx: number; tag: string }[];
};
const sqlOf = (tag: string) => readFileSync(join(process.cwd(), "drizzle", `${tag}.sql`), "utf8");

let client: PGlite;

/** A database as production is before this migration: every earlier migration, and none after. */
beforeEach(async () => {
  client = new PGlite();
  for (const { idx, tag } of journal.entries) {
    if (idx >= 135) break;
    for (const statement of sqlOf(tag).split(BREAKPOINT)) await client.exec(statement);
  }
});

afterEach(async () => {
  await client.close();
});

const runMigration = () =>
  // In one transaction, as the migrator runs it.
  client.transaction(async (tx) => {
    for (const statement of sqlOf("0135_platform_admin_flag").split(BREAKPOINT)) await tx.exec(statement);
  });

async function user(email: string, role: string, companyId: string | null = null) {
  const { rows } = await client.query<{ id: string }>(
    `insert into users (email, role, company_id) values ($1, $2, $3) returning id`,
    [email, role, companyId],
  );
  return rows[0]!.id;
}

async function row(id: string) {
  const { rows } = await client.query<{ role: string; is_platform_admin: boolean; company_id: string | null }>(
    `select role, is_platform_admin, company_id from users where id = $1`,
    [id],
  );
  return rows[0];
}

describe("migration 0135", () => {
  it("moves platform operators onto the flag and leaves everyone else alone", async () => {
    const { rows } = await client.query<{ id: string }>(
      `insert into companies (name, legal_name, slug, entity_type) values ('Acme', 'Acme', 'acme', 'limited_company') returning id`,
    );
    const companyId = rows[0]!.id;
    const ops = await user("ops@example.com", "platform_admin");
    const founder = await user("founder@example.com", "admin", companyId);
    const pending = await user("pending@example.com", "pending");

    await runMigration();

    expect(await row(ops)).toEqual({ role: "pending", is_platform_admin: true, company_id: null });
    expect(await row(founder)).toEqual({ role: "admin", is_platform_admin: false, company_id: companyId });
    expect(await row(pending)).toEqual({ role: "pending", is_platform_admin: false, company_id: null });
  });

  it("lets a platform admin have a company afterwards, and refuses the old role", async () => {
    const ops = await user("ops@example.com", "platform_admin");
    await runMigration();

    const { rows } = await client.query<{ id: string }>(
      `insert into companies (name, legal_name, slug, entity_type) values ('Ops Co', 'Ops Co', 'ops-co', 'limited_company') returning id`,
    );
    await client.query(`update users set company_id = $1, role = 'admin' where id = $2`, [rows[0]!.id, ops]);
    expect(await row(ops)).toMatchObject({ role: "admin", is_platform_admin: true });

    await expect(user("again@example.com", "platform_admin")).rejects.toThrow(/users_role_not_platform_admin/);
  });
});
