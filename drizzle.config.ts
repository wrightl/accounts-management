import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { postgresConnectionString } from "./src/db/connection-string";

// Next.js keeps secrets in `.env.local`; also load `.env` for CI/deploy fallbacks.
config({ path: ".env.local" });
config({ path: ".env" });

// Migrations need the owner role and a direct (non-pooled) Neon connection:
// DATABASE_URL_UNPOOLED, which the Neon integration sets to the owner (see
// docs/SECURITY.md). Same order as scripts/migrate-on-build.mjs.
const rawUrl =
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.DATABASE_URL ||
  "";
const url = rawUrl ? postgresConnectionString(rawUrl) : "";

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url },
  // v1 always asks before data-loss statements in push; `strict` is gone.
  verbose: true,
});
