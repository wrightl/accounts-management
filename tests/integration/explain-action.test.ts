import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companyMemberships, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import type { EntityType } from "@/lib/menu/features";
import { explainFigureAction } from "@/actions/explain";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_explain", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "explain@example.com" },
    firstName: "Explain",
    lastName: "Person",
    publicMetadata: {},
  })),
}));
const ai = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/ai/models", () => ({ aiGatewayConfigured: () => ai.on }));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

async function signedInAs(role: "admin" | "user" | "accountant", entityType: EntityType = "limited_company") {
  const company = await seedCompany(db, { entityType });
  const [user] = await db
    .insert(users)
    .values({
      companyId: company.id,
      clerkUserId: "user_clerk_explain",
      email: "explain@example.com",
      name: "Explain Person",
      role,
    })
    .returning();
  await db.insert(companyMemberships).values({ userId: user!.id, companyId: company.id, role });
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  ai.on = true;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("explaining a figure from the panel", () => {
  it.each(["admin", "user"] as const)(
    "explains Overview and Safe to pay figures to a %s",
    async (role) => {
      await signedInAs(role);
      expect(await explainFigureAction("dashboard.profit", "fy")).toMatchObject({
        ok: true,
        askAvailable: true,
      });
      expect(await explainFigureAction("safe_to_pay.now")).toMatchObject({ ok: true });
      expect(await explainFigureAction("reserves.available")).toMatchObject({ ok: true });
      expect(await explainFigureAction("forecast.low_point")).toMatchObject({ ok: true });
      expect(await explainFigureAction("reports.costs")).toMatchObject({ ok: true });
    },
  );

  it("refuses an accountant the figures their screens don't show", async () => {
    await signedInAs("accountant");
    for (const id of ["dashboard.profit", "safe_to_pay.now", "reserves.available"]) {
      expect(await explainFigureAction(id), id).toMatchObject({
        ok: false,
        error: "You do not have permission to do that.",
      });
    }
  });

  it("explains Reports and VAT figures to an accountant, but not the forecast", async () => {
    await signedInAs("accountant");
    expect(await explainFigureAction("reports.income", "2026-04-01_2027-03-31")).toMatchObject({
      ok: true,
      // The Ask box is on a page accountants can't open.
      askAvailable: false,
    });
    expect(await explainFigureAction("reports.costs")).toMatchObject({ ok: true });
    // Allowed, though this company has no VAT return to explain.
    expect(await explainFigureAction("vat.due")).toMatchObject({
      ok: false,
      error: "The company isn't registered for VAT.",
    });
    expect(await explainFigureAction("forecast.low_point")).toMatchObject({
      ok: false,
      error: "You do not have permission to do that.",
    });
  });

  it("refuses limited-company figures for a sole trader, and unknown figures", async () => {
    await signedInAs("admin", "sole_trader");
    expect(await explainFigureAction("safe_to_pay.now")).toMatchObject({
      ok: false,
      error: "That figure is only for limited companies.",
    });
    expect(await explainFigureAction("dashboard.nope")).toMatchObject({ ok: false });
    expect(await explainFigureAction("dashboard.profit")).toMatchObject({ ok: true });
  });

  it("offers the Ask box only when AI is on", async () => {
    ai.on = false;
    await signedInAs("admin");
    expect(await explainFigureAction("dashboard.collected")).toMatchObject({
      ok: true,
      askAvailable: false,
    });
  });
});
