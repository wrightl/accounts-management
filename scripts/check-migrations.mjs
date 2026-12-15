#!/usr/bin/env node
/**
 * Fail when the Drizzle migrations need attention: `drizzle-kit check` reports
 * conflicting migrations from parallel branches as an error, but schema.ts
 * changes with no migration only as a warning. Both fail here.
 *
 * In CI a pull request is checked out merged with main, so a branch whose
 * migration clashes with one merged since is caught before it lands. To fix
 * one, merge main, delete the branch's own unmerged migration folder and run
 * `npm run db:generate` again. Never `--fix-conflicts`: it can delete
 * migrations already merged, which databases have run.
 */
import { spawnSync } from "node:child_process";

const run = spawnSync("npx", ["drizzle-kit", "check", "--output", "json"], {
  encoding: "utf8",
  // drizzle-kit check reads only local files; keep it away from any database.
  env: { ...process.env, DATABASE_URL: "", DATABASE_URL_UNPOOLED: "" },
});

const line = run.stdout
  .split("\n")
  .reverse()
  .find((l) => l.trim().startsWith("{"));
if (!line) {
  console.error("drizzle-kit check gave no JSON result.");
  console.error(run.stdout, run.stderr);
  process.exit(1);
}

const result = JSON.parse(line);
const problems = [...(result.error ? [result.error] : []), ...(result.warnings ?? [])];
if (result.status === "ok" && problems.length === 0) {
  console.log("Drizzle migrations: ok");
  process.exit(0);
}
console.error("Drizzle migrations need attention:");
for (const p of problems) console.error(`- ${JSON.stringify(p, null, 2)}`);
process.exit(1);
