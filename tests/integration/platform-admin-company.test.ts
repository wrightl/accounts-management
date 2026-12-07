import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companyMemberships, users } from "@/db/schema";
import { completeOnboarding } from "@/actions/onboarding";
import { invitePlatformAdmin } from "@/actions/platform";
import { seedCompany } from "@/lib/test/seed-company";
import { listPlatformUsers } from "@/lib/platform/queries";
import { requirePlatformAdmin } from "@/lib/platform";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { TERMS_NOT_ACCEPTED_ERROR } from "@/lib/terms";
import { getMembership, upsertMembership } from "@/lib/users";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    // A trial, so onboarding sends nothing to Stripe.
    get: (name: string) => (name === "alfa_signup_plan" ? { name, value: '{"plan":"trial"}' } : undefined),
    set: () => {},
    delete: () => {},
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));

vi.mock("@/lib/clerk-invite", () => ({
  sendClerkInvitation: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_ops", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "ops@example.com" },
    firstName: "Ops",
    lastName: "Admin",
    publicMetadata: {},
  })),
  clerkClient: vi.fn(async () => ({
    invitations: {
      createInvitation: vi.fn(async () => ({})),
      getInvitationList: vi.fn(async () => ({ data: [] })),
      revokeInvitation: vi.fn(async () => ({})),
    },
    users: { updateUser: vi.fn(), deleteUser: vi.fn() },
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_mock";
  process.env.CLERK_SECRET_KEY = "sk_test_mock";

  await db.insert(users).values({
    clerkUserId: "user_clerk_ops",
    email: "ops@example.com",
    name: "Ops Admin",
    isPlatformAdmin: true,
    companyId: null,
  });
});

afterEach(async () => {
  delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  delete process.env.CLERK_SECRET_KEY;
  setTestDb(null);
  await ctx.client.close();
});

async function opsRow() {
  const [row] = await db.select().from(users).where(eq(users.clerkUserId, "user_clerk_ops"));
  return row!;
}

function onboardingForm(): FormData {
  const form = new FormData();
  form.set("entityType", "sole_trader");
  form.set("userName", "Ops Admin");
  form.set("name", "Ops Trading");
  form.set("legalName", "Ops Admin");
  form.set("financialYearEndMonth", "3");
  form.set("vatRegistered", "no");
  return form;
}

describe("completeOnboarding", () => {
  it("lets a platform admin set up a company, and they keep the portal", async () => {
    await db
      .update(users)
      .set({ termsAcceptedVersion: LEGAL_TERMS_VERSION, termsAcceptedAt: new Date() })
      .where(eq(users.clerkUserId, "user_clerk_ops"));

    await expect(completeOnboarding(onboardingForm())).rejects.toThrow("REDIRECT:/welcome");

    const ops = await opsRow();
    expect(ops).toMatchObject({ role: "admin", isPlatformAdmin: true });
    expect(ops.companyId).not.toBeNull();
    expect(await getMembership(ops.id, ops.companyId!)).toEqual({ role: "admin" });

    // The same session still opens the platform portal, with its company.
    expect(await requirePlatformAdmin()).toMatchObject({
      isPlatformAdmin: true,
      companyId: ops.companyId,
      role: "admin",
    });
  });

  it("still needs a platform admin to agree to the terms first", async () => {
    const result = await completeOnboarding(onboardingForm());
    expect(result).toEqual({ ok: false, error: TERMS_NOT_ACCEPTED_ERROR });
    expect((await opsRow()).companyId).toBeNull();
  });
});

describe("invitePlatformAdmin", () => {
  it("creates a platform admin with no company and sends invite", async () => {
    const form = new FormData();
    form.set("email", "new-ops@example.com");
    form.set("name", "New Ops");

    const result = await invitePlatformAdmin(form);
    expect(result.ok).toBe(true);

    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.email, "new-ops@example.com"));
    expect(row.isPlatformAdmin).toBe(true);
    expect(row.role).toBe("pending");
    expect(row.companyId).toBeNull();
    expect(row.clerkUserId).toBeNull();
    expect(row.name).toBe("New Ops");
  });

  it("gives an existing company user platform access and keeps their company", async () => {
    const company = await seedCompany(db);
    const [member] = await db
      .insert(users)
      .values({
        email: "member@example.com",
        name: "Member",
        role: "user",
        companyId: company.id,
      })
      .returning();
    await db.insert(companyMemberships).values({ userId: member.id, companyId: company.id, role: "user" });

    const form = new FormData();
    form.set("email", "member@example.com");

    const result = await invitePlatformAdmin(form);
    expect(result).toEqual({ ok: true, id: member.id });

    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row).toMatchObject({ isPlatformAdmin: true, role: "user", companyId: company.id });
    expect(await getMembership(member.id, company.id)).toEqual({ role: "user" });

    const admins = await listPlatformUsers();
    expect(admins.some((u) => u.email === "member@example.com")).toBe(true);
  });

  it("rejects an email that is already a platform admin", async () => {
    const form = new FormData();
    form.set("email", "ops@example.com");

    const result = await invitePlatformAdmin(form);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/already a platform admin/i);
  });
});

describe("listPlatformUsers", () => {
  it("returns only platform admins", async () => {
    const company = await seedCompany(db);
    const [member] = await db
      .insert(users)
      .values({
        email: "member@example.com",
        role: "user",
        companyId: company.id,
      })
      .returning();
    await db.insert(companyMemberships).values({
      userId: member.id,
      companyId: company.id,
      role: "user",
    });

    const rows = await listPlatformUsers();
    expect(rows.map((r) => r.email)).toEqual(["ops@example.com"]);
  });
});

describe("platform admin invariants", () => {
  it("rejects the retired platform_admin role on users", async () => {
    await expect(
      db.insert(users).values({
        email: "bad-ops@example.com",
        role: "platform_admin",
        companyId: null,
      }),
    ).rejects.toThrow();
  });

  it("rejects membership rows with platform_admin role", async () => {
    const company = await seedCompany(db);
    const [member] = await db
      .insert(users)
      .values({
        email: "member@example.com",
        role: "user",
        companyId: company.id,
      })
      .returning();

    await expect(
      db.insert(companyMemberships).values({
        userId: member.id,
        companyId: company.id,
        role: "platform_admin",
      }),
    ).rejects.toThrow();
  });

  it("lets a platform admin hold a membership and an inbound slug", async () => {
    const company = await seedCompany(db);
    const ops = await opsRow();

    await upsertMembership(ops.id, company.id, "admin");
    await db.update(users).set({ expenseInboundSlug: "ops" }).where(eq(users.id, ops.id));

    expect(await getMembership(ops.id, company.id)).toEqual({ role: "admin" });
    expect(await opsRow()).toMatchObject({ isPlatformAdmin: true, expenseInboundSlug: "ops" });
  });
});
