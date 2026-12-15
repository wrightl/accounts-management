#!/usr/bin/env node
/**
 * One-off, for the move to drizzle-kit v1. Delete once that has shipped.
 *
 * Migrations 0011 to 0083 were written without snapshots, so 0084's snapshot
 * follows 0010's. `drizzle-kit up` needs a snapshot for every migration in the
 * 0.x journal, and stops at the first one missing. This writes stand-ins for
 * the gap, each a copy of 0010's, chained by prevId, and points 0084 at the
 * last of them.
 *
 * The stand-ins only describe the schema between 0010 and 0084 wrongly. No SQL
 * changes, and every later snapshot is untouched, so the converted history ends
 * at the same schema and the migrator matches applied rows as before.
 *
 * Run from the repo root, before `drizzle-kit up`:
 *   node scripts/fill-snapshot-gap.mjs
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const META = join(process.cwd(), "drizzle", "meta");
const FIRST_MISSING = 11;
const NEXT_PRESENT = 84;

const pathOf = (n) => join(META, `${String(n).padStart(4, "0")}_snapshot.json`);
const read = (n) => JSON.parse(readFileSync(pathOf(n), "utf8"));

const base = read(FIRST_MISSING - 1);
const after = read(NEXT_PRESENT);
if (after.prevId !== base.id) {
  console.error(`${pathOf(NEXT_PRESENT)} no longer follows ${pathOf(FIRST_MISSING - 1)}: nothing to fill.`);
  process.exit(1);
}

let prevId = base.id;
for (let n = FIRST_MISSING; n < NEXT_PRESENT; n++) {
  if (existsSync(pathOf(n))) {
    console.error(`${pathOf(n)} already exists: stopping without changes past it.`);
    process.exit(1);
  }
  const id = randomUUID();
  writeFileSync(pathOf(n), `${JSON.stringify({ ...base, id, prevId }, null, 2)}\n`);
  prevId = id;
}
writeFileSync(pathOf(NEXT_PRESENT), `${JSON.stringify({ ...after, prevId }, null, 2)}\n`);
console.log(`Wrote stand-in snapshots ${FIRST_MISSING} to ${NEXT_PRESENT - 1}.`);
