import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, companyMemberships, notifications, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

const clerk = vi.hoisted(() => ({
  createInvitation: vi.fn(async () => ({})),
  updateUser: vi.fn(async () => ({})),
  deleteUser: vi.fn(async () => ({})),
  getInvitationList: vi.fn(async () => ({ data: [] })),
  revokeInvitation: vi.fn(async () => ({})),
}));
const clerkClient = {
  invitations: {
    createInvitation: clerk.createInvitation,
    getInvitationList: clerk.getInvitationList,
    revokeInvitation: clerk.revokeInvitation,
  },
  users: { updateUser: clerk.updateUser, deleteUser: clerk.deleteUser },
};
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_admin", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "admin@example.com", verification: { status: "verified" } },
    firstName: "Admin",
    lastName: "User",
    publicMetadata: {},
  })),
  clerkClient: vi.fn(async () => clerkClient),
}));
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => clerkClient) }));

const emailMocks = vi.hoisted(() => ({ sendEmail: vi.fn(async () => ({ id: "sent" })) }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: emailMocks.sendEmail,
}));

// Billing behaves as if Stripe were set up, so each billing action would get
// past its own checks and only the demo guard can stop it.
vi.mock("@/lib/billing/catalog", async (original) => ({
  ...(await original<typeof import("@/lib/billing/catalog")>()),
  isStripeConfigured: vi.fn(async () => true),
}));
const pushMocks = vi.hoisted(() => ({ sendPushToUser: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications/push", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/push")>()),
  sendPushToUser: pushMocks.sendPushToUser,
}));

const { DEMO_REFUSAL, DEMO_AI_CALLS_PER_HOUR, aiCallAllowed } = await import("@/lib/demo/guard");
const { hasPermission, requireActionPermission } = await import("@/lib/auth");
const { inviteUser, deleteUser, updateUser, updateUserRole } = await import("@/actions/users");
const { deleteCompany } = await import("@/actions/settings");
const { startStripeConnectOnboarding } = await import("@/actions/online-payments");
const { updateMyInboundAlias } = await import("@/actions/inbound-alias");
const { cancelSubscriptionAtPeriodEnd, selectBillingPlan, switchSignupToTrial } = await import("@/actions/billing");
const { connectHmrc } = await import("@/actions/hmrc");
const { notify } = await import("@/lib/notifications");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;
let memberId: string;

async function setDemo(isDemo: boolean) {
  await db.update(companies).set({ isDemo }).where(eq(companies.id, companyId));
}

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  vi.clearAllMocks();
  const company = await seedCompany(db, { name: "Brightwater Advisory Ltd", isDemo: true });
  companyId = company.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_admin", email: "admin@example.com", name: "Admin", role: "admin" })
    .returning();
  adminId = admin!.id;
  const [member] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_member", email: "member@example.com", name: "Member", role: "user" })
    .returning();
  memberId = member!.id;
  await db.insert(companyMemberships).values([
    { userId: adminId, companyId, role: "admin" },
    { userId: memberId, companyId, role: "user" },
  ]);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("actions refused in a demo company", () => {
  it("refuses to connect HMRC, and pages don't offer it", async () => {
    expect(await requireActionPermission("tax:connect")).toEqual({ ok: false, error: DEMO_REFUSAL });
    expect(await hasPermission("tax:connect")).toBe(false);
    expect(await hasPermission("tax:prepare")).toBe(true);
    expect(await connectHmrc()).toEqual({ ok: false, error: DEMO_REFUSAL });
  });

  it("refuses to invite, remove, rename or re-role members, and leaves Clerk alone", async () => {
    expect(await inviteUser(form({ email: "someone.real@example.com", role: "user" }))).toMatchObject({
      ok: false,
      error: DEMO_REFUSAL,
    });
    expect(await deleteUser(memberId)).toMatchObject({ ok: false, error: DEMO_REFUSAL });
    expect(await updateUser(memberId, form({ name: "Renamed", role: "user" }))).toMatchObject({
      ok: false,
      error: DEMO_REFUSAL,
    });
    expect(await updateUserRole(memberId, form({ role: "admin" }))).toMatchObject({ ok: false, error: DEMO_REFUSAL });

    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(clerk.deleteUser).not.toHaveBeenCalled();
    expect(clerk.updateUser).not.toHaveBeenCalled();
    const [member] = await db.select().from(users).where(eq(users.id, memberId));
    expect(member).toMatchObject({ name: "Member", role: "user" });
  });

  it("refuses to delete the company", async () => {
    expect(await deleteCompany("Brightwater Advisory Ltd")).toMatchObject({ ok: false, error: DEMO_REFUSAL });
    const [row] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId));
    expect(row).toBeDefined();
  });

  it("refuses Stripe Connect and claiming a receipts address", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_demo_guard");
    try {
      expect(await startStripeConnectOnboarding()).toMatchObject({ ok: false, error: DEMO_REFUSAL });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await updateMyInboundAlias("my-receipts")).toMatchObject({ ok: false, error: DEMO_REFUSAL });
  });

  it("refuses billing changes at each of billing's three checks", async () => {
    // selectBillingPlan checks inline; switchSignupToTrial goes through
    // requireSubscribeGateCompany; cancelling through requireCompanyBillingAuth.
    expect(await selectBillingPlan(form({ plan: "premium", interval: "month" }))).toEqual({
      ok: false,
      error: DEMO_REFUSAL,
    });
    expect(await switchSignupToTrial()).toEqual({ ok: false, error: DEMO_REFUSAL });
    expect(await cancelSubscriptionAtPeriodEnd()).toEqual({ ok: false, error: DEMO_REFUSAL });
  });

  it("still allows the same actions in a real company", async () => {
    await setDemo(false);
    expect(await requireActionPermission("tax:connect")).toMatchObject({ ok: true });
    expect(await updateUser(memberId, form({ name: "Renamed", role: "user" }))).toMatchObject({ ok: true });
  });
});

describe("notifications in a demo company", () => {
  // Emailed and pushed to admins by default, so only the demo check stops them.
  const failedReceipt = {
    type: "expense.inbound.failed" as const,
    title: "A receipt email couldn't be read",
    body: "Open it to see why.",
    roles: ["admin" as const],
  };

  it("are kept in the app, and never emailed or pushed", async () => {
    await notify({ companyId, ...failedReceipt });
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.companyId, companyId), eq(notifications.userId, adminId)));
    expect(rows).toHaveLength(1);
    expect(emailMocks.sendEmail).not.toHaveBeenCalled();
    expect(pushMocks.sendPushToUser).not.toHaveBeenCalled();
  });

  it("are emailed and pushed as usual for a real company", async () => {
    await setDemo(false);
    await notify({ companyId, ...failedReceipt });
    await vi.waitFor(() => expect(emailMocks.sendEmail).toHaveBeenCalledTimes(1));
    expect(pushMocks.sendPushToUser).toHaveBeenCalledTimes(1);
  });
});

describe("AI calls in a demo company", () => {
  it("are capped each hour, while a real company is never counted", async () => {
    for (let i = 0; i < DEMO_AI_CALLS_PER_HOUR; i++) expect(await aiCallAllowed(companyId)).toBe(true);
    expect(await aiCallAllowed(companyId)).toBe(false);

    const real = await seedCompany(db, { name: "Real Customer Ltd" });
    for (let i = 0; i < DEMO_AI_CALLS_PER_HOUR + 1; i++) expect(await aiCallAllowed(real.id)).toBe(true);
  });
});
