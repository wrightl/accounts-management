#!/usr/bin/env node
/**
 * Apply Drizzle migrations over a direct Postgres TCP connection (`pg`).
 * drizzle-kit migrate auto-selects @neondatabase/serverless (WebSocket), which
 * fails in Node with the warning the CLI prints and then exits 1.
 *
 * Prefers DATABASE_URL_MIGRATE: the owner role, the only one that may change
 * the schema (docs/SECURITY.md). Falls back to DATABASE_URL_UNPOOLED (required
 * for session-level migrate; the owner role when set by the Neon integration),
 * then DATABASE_URL, so local dev keeps working. Never DATABASE_URL_APP: that is
 * the app's alfa_app role, which can only read and write rows.
 * Skips when neither URL is set (local/CI builds without a database).
 *
 * Postgres will not let you *use* a newly added enum value in the same
 * transaction that added it. Drizzle wraps every pending file in one
 * transaction, so `role = pending` is applied here after migrate commits.
 *
 * Do not ALTER TYPE "role" before migrate: on a fresh database the type is
 * created in 0000_init.sql, so a pre-migrate ALTER fails with
 * `type "role" does not exist`.
 *
 * After schema migrate, install-time data migrations run
 * (`scripts/data-migrate.ts`) — versioned bootstrap / DML, fail the build
 * if incomplete.
 */
import { config } from "dotenv";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

config({ path: ".env.local" });
config({ path: ".env" });

const url =
  process.env.DATABASE_URL_MIGRATE ||
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.DATABASE_URL;
if (!url) {
  console.log("Skipping migrations (no DATABASE_URL)");
  process.exit(0);
}

if (url.includes("-pooler")) {
  console.warn(
    "Migrating over a pooled URL can fail. Set DATABASE_URL_MIGRATE or DATABASE_URL_UNPOOLED to the direct Neon connection string.",
  );
}

/** Keep in sync with src/db/connection-string.ts — this script is plain Node. */
function postgresConnectionString(connectionString) {
  const qIndex = connectionString.indexOf("?");
  if (qIndex === -1) return connectionString;
  const base = connectionString.slice(0, qIndex);
  const params = new URLSearchParams(connectionString.slice(qIndex + 1));
  if (params.get("uselibpqcompat") === "true") return connectionString;
  const mode = params.get("sslmode")?.toLowerCase();
  if (!mode || !["prefer", "require", "verify-ca"].includes(mode)) {
    return connectionString;
  }
  params.set("sslmode", "verify-full");
  return `${base}?${params.toString()}`;
}

const client = new pg.Client({
  connectionString: postgresConnectionString(url),
});

async function roleTypeExists() {
  const { rowCount } = await client.query(
    `SELECT 1 FROM pg_type WHERE typname = 'role' LIMIT 1`,
  );
  return (rowCount ?? 0) > 0;
}

try {
  await client.connect();

  const db = drizzle(client);
  await migrate(db, { migrationsFolder: "drizzle" });

  if (await roleTypeExists()) {
    await client.query(
      `ALTER TYPE "role" ADD VALUE IF NOT EXISTS 'pending'`,
    );
    await client.query(
      `ALTER TYPE "role" ADD VALUE IF NOT EXISTS 'platform_admin'`,
    );
    await client.query(
      `ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'pending'`,
    );
  }

  console.log("Migrations applied");
} catch (err) {
  const cause = err && typeof err === "object" && "cause" in err ? err.cause : undefined;
  console.error(err instanceof Error ? err.message : err);
  if (cause) console.error(cause);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}

const tsx = join(dirname(fileURLToPath(import.meta.url)), "../node_modules/.bin/tsx");
console.log("Running install-time data migrations");
// Data migrations may use server modules such as the secret box, which
// import "server-only"; the stub makes that a no-op outside Next.
const dataResult = spawnSync(tsx, ["--require", "./scripts/stub-server-only.cjs", "scripts/data-migrate.ts"], {
  stdio: "inherit",
  env: process.env,
});
if (dataResult.status !== 0) {
  console.error("Data migrations failed");
  process.exit(dataResult.status ?? 1);
}
