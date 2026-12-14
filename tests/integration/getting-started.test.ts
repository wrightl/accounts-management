import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companyMemberships, dataOnboarding, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { hideGettingStarted, showGettingStarted } from "@/actions/getting-started";
import { getGettingStarted, getGettingStartedFlags } from "@/lib/getting-started/queries";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

let signedIn = "user_clerk_a";
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: signedIn, sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: `${signedIn}@example.com` },
    firstName: "Test",
    lastName: "Person",
    publicMetadata: {},
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let a: string;
let b: string;

async function addPerson(clerkUserId: string, role: "admin" | "user" | "pending" = "admin") {
  const [person] = await db
    .insert(users)
    .values({ companyId, clerkUserId, email: `${clerkUserId}@example.com`, name: clerkUserId, role })
    .returning();
  await db.insert(companyMemberships).values({ userId: person!.id, companyId, role });
  return person!.id;
}

function view(userId: string) {
  return getGettingStarted({ userId, companyId, entityType: "limited_company", fmt: "iso" });
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db)).id;
  otherCompanyId = (await seedCompany(db, { name: "Other Co", slug: "other-co" })).id;
  signedIn = "user_clerk_a";
  a = await addPerson("user_clerk_a");
  b = await addPerson("user_clerk_b");
  // A also belongs to another company, which hiding here mustn't touch.
  await db.insert(companyMemberships).values({ userId: a, companyId: otherCompanyId, role: "admin" });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("Getting started", () => {
  it("is open for a new company: the first step and the checklist", async () => {
    expect(await view(a)).toMatchObject({ visible: true, firstStepOpen: true, historyOpen: true });
  });

  it("is hidden only for the person who hides it, in this company", async () => {
    expect(await hideGettingStarted()).toMatchObject({ ok: true });
    expect(await view(a)).toEqual({ visible: false, hidden: true });
    expect(await view(b)).toMatchObject({ visible: true });
    expect(await getGettingStartedFlags(a, otherCompanyId)).toEqual({ hidden: false });
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "user.getting_started.hide")));
    expect(entry).toMatchObject({ actorUserId: a, entityId: a });
  });

  it("closes by itself once the first step is settled and the checklist is put away", async () => {
    await db.insert(auditLog).values({ companyId, action: "onboarding.first_win_skipped" });
    expect(await view(a)).toMatchObject({ visible: true, firstStepOpen: false, historyOpen: true });
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    expect(await view(a)).toEqual({ visible: false, hidden: false });
  });

  it("only counts this company's first step and checklist", async () => {
    await db.insert(auditLog).values({ companyId: otherCompanyId, action: "onboarding.first_win_skipped" });
    await db.insert(dataOnboarding).values({ companyId: otherCompanyId, status: "dismissed" });
    expect(await view(a)).toMatchObject({ visible: true, firstStepOpen: true, historyOpen: true });
  });

  it("comes back from Settings, reopening a checklist put away for the company", async () => {
    await hideGettingStarted();
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    expect(await showGettingStarted()).toMatchObject({ ok: true });
    expect(await view(a)).toMatchObject({ visible: true, historyOpen: true });
    const [row] = await db.select().from(dataOnboarding).where(eq(dataOnboarding.companyId, companyId));
    expect(row!.status).toBe("active");
  });

  it("leaves a paused checklist as it was when brought back", async () => {
    await db.insert(dataOnboarding).values({ companyId, status: "paused", pausedAt: new Date() });
    await showGettingStarted();
    const [row] = await db.select().from(dataOnboarding).where(eq(dataOnboarding.companyId, companyId));
    expect(row!.status).toBe("paused");
  });

  it("can be brought back only by someone who can add records", async () => {
    signedIn = "user_clerk_pending";
    const pending = await addPerson("user_clerk_pending", "pending");
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    expect(await showGettingStarted()).toMatchObject({ ok: false });
    const [row] = await db.select().from(dataOnboarding).where(eq(dataOnboarding.companyId, companyId));
    expect(row!.status).toBe("dismissed");
    expect(await getGettingStartedFlags(pending, companyId)).toEqual({ hidden: false });
  });
});
