import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, companyMemberships, users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_prospect", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "prospect@example.com", verification: { status: "verified" } },
    firstName: "Pat",
    lastName: "Prospect",
    publicMetadata: {},
  })),
}));

const { completeOnboarding } = await import("@/actions/onboarding");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let prospectId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  // A prospect with a demo copy open: the copy's books don't matter here, only that it's a demo.
  const [demo] = await db
    .insert(companies)
    .values({
      entityType: "limited_company",
      name: "Brightwater Advisory",
      legalName: "Brightwater Advisory Ltd",
      slug: "brightwater-copy-test",
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 86_400_000),
      demoReadyAt: new Date(),
    })
    .returning();
  const [prospect] = await db
    .insert(users)
    .values({
      clerkUserId: "user_clerk_prospect",
      email: "prospect@example.com",
      name: "Pat Prospect",
      role: "admin",
      companyId: demo!.id,
      termsAcceptedVersion: LEGAL_TERMS_VERSION,
      termsAcceptedAt: new Date(),
    })
    .returning();
  prospectId = prospect!.id;
  await db.update(companies).set({ demoOwnerUserId: prospectId });
  await db.insert(companyMemberships).values({ userId: prospectId, companyId: demo!.id, role: "admin" });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function onboardingForm() {
  const form = new FormData();
  form.set("entityType", "limited_company");
  form.set("userName", "Pat Prospect");
  form.set("name", "Pat's Own Ltd");
  form.set("legalName", "Pat's Own Ltd");
  form.set("companyNumber", "12345678");
  form.set("financialYearEndMonth", "3");
  form.set("vatRegistered", "no");
  return form;
}

describe("onboarding someone exploring a demo copy", () => {
  it("lets them set up their own business, rather than sending them back to the demo", async () => {
    // Past the "already has a company" redirect, onboarding goes on to ask for
    // a plan: none was chosen in this test, so that's where it stops.
    const result = await completeOnboarding(onboardingForm());
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/subscription tier/i) });
  });

  it("still sends someone with a business of their own to their dashboard", async () => {
    const real = await seedCompany(db, { name: "Pat's Own Ltd" });
    await db.insert(companyMemberships).values({ userId: prospectId, companyId: real.id, role: "admin" });
    await expect(completeOnboarding(onboardingForm())).rejects.toThrow("REDIRECT:/dashboard");
  });
});
