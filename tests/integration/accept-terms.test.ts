import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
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

const auditFailure = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    writeAudit: async (...args: Parameters<typeof actual.writeAudit>) => {
      if (auditFailure.fail) throw new Error("audit down");
      return actual.writeAudit(...args);
    },
  };
});

const { acceptTerms } = await import("@/actions/legal");
const { completeOnboarding } = await import("@/actions/onboarding");
const { startDemoCopy } = await import("@/actions/demo");
const { default: AppLayout } = await import("@/app/(app)/layout");
const { default: OnboardingPage } = await import("@/app/onboarding/page");
const { default: DemoPage } = await import("@/app/demo/page");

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
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it("records the version and time, then carries on to a safe next page", async () => {
    const form = new FormData();
    form.set("agree", "on");
    form.set("next", "//evil.com");
    await expect(acceptTerms(form)).rejects.toThrow("REDIRECT:/onboarding");
    const row = await newbie();
    expect(row.termsAcceptedVersion).toBe(LEGAL_TERMS_VERSION);
    expect(row.termsAcceptedAt).toBeInstanceOf(Date);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "terms.accepted"));
    expect(audits).toEqual([
      expect.objectContaining({
        companyId: null,
        actorUserId: row.id,
        entityType: "user",
        entityId: row.id,
        meta: { version: LEGAL_TERMS_VERSION },
      }),
    ]);
  });
});

describe("acceptTerms when the audit write fails", () => {
  afterEach(() => {
    auditFailure.fail = false;
  });

  it("leaves the person at the gate so they can try again", async () => {
    auditFailure.fail = true;
    const form = new FormData();
    form.set("agree", "on");
    await expect(acceptTerms(form)).rejects.toThrow("audit down");
    const row = await newbie();
    expect(row.termsAcceptedVersion).toBeNull();
    expect(row.termsAcceptedAt).toBeNull();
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
    form.set("vatRegistered", "no");
    const result = await completeOnboarding(form);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/agree to the terms/i) });
  });
});

describe("startDemoCopy", () => {
  it("is refused until the terms are agreed", async () => {
    const result = await startDemoCopy("ltd");
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/agree to the terms/i) });
  });
});

describe("pages send someone who hasn't agreed to the gate", () => {
  it.each([
    ["app layout", () => AppLayout({ children: null }), "/dashboard"],
    ["onboarding", () => OnboardingPage(), "/onboarding"],
    ["demo", () => DemoPage(), "/demo"],
  ])("%s", async (_name, render, next) => {
    await expect(render()).rejects.toThrow(`REDIRECT:/accept-terms?next=${encodeURIComponent(next)}`);
  });

  it("sends them again when they agreed to an older version", async () => {
    await db
      .update(users)
      .set({ termsAcceptedVersion: "2020-01-01", termsAcceptedAt: new Date("2020-01-01") })
      .where(eq(users.clerkUserId, "user_clerk_newbie"));
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/accept-terms?next=%2Fonboarding");

    const form = new FormData();
    form.set("agree", "on");
    form.set("next", "/onboarding");
    await expect(acceptTerms(form)).rejects.toThrow("REDIRECT:/onboarding");
    const row = await newbie();
    expect(row.termsAcceptedVersion).toBe(LEGAL_TERMS_VERSION);
    expect(row.termsAcceptedAt!.getFullYear()).toBeGreaterThan(2020);
  });
});
