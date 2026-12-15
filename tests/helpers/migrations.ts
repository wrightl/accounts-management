import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * drizzle-kit v1 keeps each migration in its own folder,
 * `drizzle/<UTC timestamp>_<name>/migration.sql`, and applies them in folder
 * order. Tests find a migration by its name, which is unique.
 */
const DRIZZLE = join(process.cwd(), "drizzle");
const BREAKPOINT = "--> statement-breakpoint";

/** Every migration folder, in the order the migrator applies them. */
export function migrationFolders(): string[] {
  return readdirSync(DRIZZLE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{14}_/.test(e.name))
    .map((e) => e.name)
    .sort();
}

function folderOf(name: string): string {
  const matches = migrationFolders().filter((f) => f.slice(15) === name);
  if (matches.length !== 1) throw new Error(`Expected one migration named ${name}, found ${matches.length}`);
  return matches[0];
}

/** The SQL of the migration with this name, e.g. `platform_admin_flag`. */
export function migrationSql(name: string): string {
  return readFileSync(join(DRIZZLE, folderOf(name), "migration.sql"), "utf8");
}

/** A migration's SQL split into the statements the migrator runs one by one. */
export function migrationStatements(name: string): string[] {
  return migrationSql(name).split(BREAKPOINT);
}

/** The statements of every migration before the named one, in order. */
export function statementsBefore(name: string): string[] {
  const folders = migrationFolders();
  const stop = folders.indexOf(folderOf(name));
  return folders
    .slice(0, stop)
    .flatMap((f) => readFileSync(join(DRIZZLE, f, "migration.sql"), "utf8").split(BREAKPOINT));
}
