import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_newbie", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "newbie@example.com", verification: { status: "verified" } },
    firstName: "Nia",
    lastName: "Newbie",
    publicMetadata: {},
  })),
}));

const { acceptTerms } = await import("@/actions/legal");
const { completeOnboarding } = await import("@/actions/onboarding");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  await db.insert(users).values({
    clerkUserId: "user_clerk_newbie",
    email: "newbie@example.com",
    name: "Nia Newbie",
    role: "pending",
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function newbie() {
  const [row] = await db.select().from(users).where(eq(users.clerkUserId, "user_clerk_newbie"));
  return row!;
}

describe("acceptTerms", () => {
  it("refuses without the box ticked and records nothing", async () => {
    const form = new FormData();
    form.set("next", "/dashboard");
    const result = await acceptTerms(form);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/tick the box/i) });
    const row = await newbie();
    expect(row.termsAcceptedVersion).toBeNull();
    expect(row.termsAcceptedAt).toBeNull();
  });

  it("records the version and time, then carries on to a safe next page", async () => {
    const form = new FormData();
    form.set("agree", "on");
    form.set("next", "//evil.com");
    await expect(acceptTerms(form)).rejects.toThrow("REDIRECT:/onboarding");
    const row = await newbie();
    expect(row.termsAcceptedVersion).toBe(LEGAL_TERMS_VERSION);
    expect(row.termsAcceptedAt).toBeInstanceOf(Date);
  });
});

describe("completeOnboarding", () => {
  it("is refused until the terms are agreed", async () => {
    const form = new FormData();
    form.set("entityType", "limited_company");
    form.set("userName", "Nia Newbie");
    form.set("name", "Nia's Ltd");
    form.set("legalName", "Nia's Ltd");
    form.set("companyNumber", "12345678");
    form.set("financialYearEndMonth", "3");
    const result = await completeOnboarding(form);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/agree to the terms/i) });
  });
});
