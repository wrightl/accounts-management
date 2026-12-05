import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, users } from "@/db/schema";
import {
  listAuditFilterOptions,
  listAuditPage,
  parseAuditFilters,
  type AuditFilters,
} from "@/lib/audit";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let ann: string;
let bob: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Audit Co", slug: "audit-co" })).id;
  otherCompanyId = (await seedCompany(db, { name: "Other Co", slug: "other-co" })).id;
  [{ id: ann }, { id: bob }] = await db
    .insert(users)
    .values([
      { email: "ann@example.com", name: "Ann", companyId },
      // An accountant who has since switched to another company.
      { email: "bob@example.com", name: "Bob", companyId: otherCompanyId },
    ])
    .returning({ id: users.id });

  await db.insert(auditLog).values([
    { companyId, actorUserId: ann, action: "invoice.update", createdAt: new Date("2026-11-01T10:00:00Z") },
    { companyId, actorUserId: ann, action: "client.create", createdAt: new Date("2026-11-03T12:00:00Z") },
    // 23:30 UTC on 4 Nov is still 4 Nov in London (GMT).
    { companyId, actorUserId: bob, action: "invoice.update", createdAt: new Date("2026-11-04T23:30:00Z") },
    // 23:30 UTC on 30 Jun is 1 Jul in London (BST).
    { companyId, actorUserId: bob, action: "invoice.void", createdAt: new Date("2026-06-30T23:30:00Z") },
    { companyId: otherCompanyId, actorUserId: ann, action: "secret.action", createdAt: new Date("2026-11-02T10:00:00Z") },
  ]);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function actions(filters: AuditFilters) {
  const { rows, total } = await listAuditPage(companyId, { page: 1, pageSize: 25 }, filters);
  expect(total).toBe(rows.length);
  return rows.map((r) => r.action).sort();
}

describe("listAuditPage filters", () => {
  it("returns only this company's entries when unfiltered", async () => {
    expect(await actions({})).toEqual([
      "client.create",
      "invoice.update",
      "invoice.update",
      "invoice.void",
    ]);
  });

  it("filters by actor, including one now working in another company", async () => {
    expect(await actions({ actorUserId: ann })).toEqual(["client.create", "invoice.update"]);
    expect(await actions({ actorUserId: bob })).toEqual(["invoice.update", "invoice.void"]);
  });

  it("filters by action", async () => {
    expect(await actions({ action: "invoice.update" })).toEqual([
      "invoice.update",
      "invoice.update",
    ]);
    expect(await actions({ action: "secret.action" })).toEqual([]);
  });

  it("treats from and to as whole UK days", async () => {
    expect(await actions({ from: "2026-11-03", to: "2026-11-04" })).toEqual([
      "client.create",
      "invoice.update",
    ]);
    expect(await actions({ from: "2026-07-01", to: "2026-07-01" })).toEqual(["invoice.void"]);
    expect(await actions({ to: "2026-06-30" })).toEqual([]);
  });

  it("combines filters", async () => {
    expect(
      await actions({ actorUserId: ann, action: "invoice.update", from: "2026-11-02" }),
    ).toEqual([]);
    expect(await actions({ actorUserId: bob, action: "invoice.update", from: "2026-11-02" })).toEqual([
      "invoice.update",
    ]);
  });
});

describe("listAuditFilterOptions", () => {
  it("lists only this company's actions and actors", async () => {
    const options = await listAuditFilterOptions(companyId);
    expect(options.actions).toEqual(["client.create", "invoice.update", "invoice.void"]);
    expect(options.actors).toEqual([
      { id: ann, label: "Ann" },
      { id: bob, label: "Bob" },
    ]);
  });
});

describe("parseAuditFilters", () => {
  it("keeps valid values", () => {
    const id = "0b6f7c1e-3a2d-4c5b-9e8f-1a2b3c4d5e6f";
    expect(
      parseAuditFilters({ actor: id, action: " invoice.update ", from: "2026-11-01", to: "2026-11-30" }),
    ).toEqual({ actorUserId: id, action: "invoice.update", from: "2026-11-01", to: "2026-11-30" });
  });

  it("drops values that can't be right", () => {
    expect(
      parseAuditFilters({ actor: "not-a-uuid", action: "", from: "1/11/2026", to: "2026-02-30" }),
    ).toEqual({ actorUserId: undefined, action: undefined, from: undefined, to: undefined });
  });
});
