import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { DEFAULT_UI_PREFS, parseUiPrefs } from "@/lib/ui-prefs";
import { completeOnboarding } from "@/actions/onboarding";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
// Like the real one, redirect ends the action: a finished trial signup goes to the first win page.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    // A trial, so nothing goes to Stripe.
    get: (name: string) => (name === "alfa_signup_plan" ? { name, value: '{"plan":"trial"}' } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_easier", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@easier.example" },
    firstName: "Owner",
    lastName: "Easier",
    publicMetadata: {},
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  await db.insert(users).values({
    clerkUserId: "user_clerk_easier",
    email: "owner@easier.example",
    name: "Owner",
    role: "pending",
    termsAcceptedVersion: LEGAL_TERMS_VERSION,
    termsAcceptedAt: new Date(),
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function onboardingForm(easier: "yes" | "no" | null): FormData {
  const form = new FormData();
  form.set("entityType", "sole_trader");
  form.set("userName", "Owner Easier");
  form.set("name", "Easier Trading");
  form.set("legalName", "Owner Easier");
  form.set("financialYearEndMonth", "3");
  form.set("vatRegistered", "no");
  if (easier) form.set("easier", easier);
  return form;
}

async function savedPrefs() {
  const [row] = await db
    .select({ uiPrefs: users.uiPrefs })
    .from(users)
    .where(eq(users.clerkUserId, "user_clerk_easier"));
  return parseUiPrefs(row!.uiPrefs);
}

describe("onboarding's 'make it easier' question", () => {
  it("turns on Simple view and everyday words when answered yes", async () => {
    await expect(completeOnboarding(onboardingForm("yes"))).rejects.toThrow("NEXT_REDIRECT /welcome");
    expect(await savedPrefs()).toMatchObject({ view: "simple", language: "plain" });
  });

  it.each(["no", null] as const)("leaves the defaults when answered %s", async (easier) => {
    await expect(completeOnboarding(onboardingForm(easier))).rejects.toThrow("NEXT_REDIRECT /welcome");
    expect(await savedPrefs()).toMatchObject({
      view: DEFAULT_UI_PREFS.view,
      language: DEFAULT_UI_PREFS.language,
    });
  });
});
