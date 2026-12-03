import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { count, eq, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, companyBilling, companyMemberships, invoices, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
// Drawing hundreds of receipt PDFs is covered by the unit test; keep this one quick.
vi.mock("@/lib/demo/files", async (original) => ({
  ...(await original<typeof import("@/lib/demo/files")>()),
  renderReceiptPdf: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async () => ({ id: "sent" })),
}));

const clerk = vi.hoisted(() => ({
  session: { userId: "user_clerk_real_admin" },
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
  auth: vi.fn(async () => ({ userId: clerk.session.userId, sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "real.admin@example.com", verification: { status: "verified" } },
    firstName: "Real",
    lastName: "Admin",
    publicMetadata: {},
  })),
  clerkClient: vi.fn(async () => clerkClient),
}));
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => clerkClient) }));

const {
  createDemoCopy,
  expireDemoCopies,
  extendDemoCopy,
  findDemoCopy,
  hasRealCompany,
  DEMO_BUILD_STALE_MS,
  DEMO_COPIES_PER_USER_PER_HOUR,
  DEMO_COPY_CREATED_ACTION,
  DEMO_COPY_DAYS,
} = await import("@/lib/demo/copy");
const { hitRateLimit } = await import("@/lib/rate-limit");
const { getDemoFunnel } = await import("@/lib/platform/queries");
const { ensureCompanyBilling } = await import("@/lib/billing/company-billing");
const { createDemoCompany } = await import("@/lib/demo/create");
const { DEMO_CHARACTER_DOMAIN } = await import("@/lib/demo/story");
const { inviteUser } = await import("@/actions/users");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let alice: string;
let bob: string;
let aliceLtd: string;
let bobLtd: string;
let aliceSole: string;
let carol: string;
let realCompanyId: string;
const now = new Date("2026-12-02T12:00:00Z");

async function prospect(email: string, clerkUserId: string) {
  const [row] = await db.insert(users).values({ email, clerkUserId, name: email.split("@")[0], role: "pending" }).returning();
  return row!.id;
}

async function invoiceCount(companyId: string) {
  const [row] = await db.select({ n: count() }).from(invoices).where(eq(invoices.companyId, companyId));
  return row!.n;
}

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  alice = await prospect("alice@example.com", "user_clerk_alice");
  bob = await prospect("bob@example.com", "user_clerk_bob");
  const a = await createDemoCopy({ ownerUserId: alice, story: "ltd", now });
  const b = await createDemoCopy({ ownerUserId: bob, story: "ltd", now });
  const s = await createDemoCopy({ ownerUserId: alice, story: "sole_trader", now });
  if (!a.ok || !b.ok || !s.ok) throw new Error("demo copies weren't built");
  aliceLtd = a.companyId;
  bobLtd = b.companyId;
  aliceSole = s.companyId;
}, 600_000);

afterAll(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("a prospect's demo copy", () => {
  it("is a demo of their own, with them as its only admin, kept for a fortnight", async () => {
    const [company] = await db.select().from(companies).where(eq(companies.id, aliceLtd));
    expect(company).toMatchObject({ isDemo: true, demoOwnerUserId: alice, name: "Brightwater Advisory" });
    expect(company!.demoExpiresAt!.getTime() - now.getTime()).toBe(DEMO_COPY_DAYS * 86_400_000);
    const members = await db
      .select({ userId: companyMemberships.userId, role: companyMemberships.role, email: users.email })
      .from(companyMemberships)
      .innerJoin(users, eq(users.id, companyMemberships.userId))
      .where(eq(companyMemberships.companyId, aliceLtd));
    expect(members.filter((m) => m.role === "admin").map((m) => m.userId)).toEqual([alice]);
    // The story's other people are made up, on an address nobody can receive mail at or sign up with.
    const others = members.filter((m) => m.userId !== alice);
    expect(others.map((m) => m.role).sort()).toEqual(["accountant", "user"]);
    expect(others.every((m) => m.email.endsWith(`@${DEMO_CHARACTER_DOMAIN}`))).toBe(true);
    expect(await invoiceCount(aliceLtd)).toBeGreaterThan(100);
  });

  it("is built once: asking again opens the same copy", async () => {
    const again = await createDemoCopy({ ownerUserId: alice, story: "ltd", now });
    expect(again).toEqual({ ok: true, companyId: aliceLtd, created: false });
    expect((await findDemoCopy(alice, "ltd"))?.companyId).toBe(aliceLtd);
    expect((await findDemoCopy(alice, "sole_trader"))?.companyId).toBe(aliceSole);
  });

  it("is separate from everyone else's", async () => {
    expect(bobLtd).not.toBe(aliceLtd);
    const slugs = await db
      .select({ slug: companies.slug })
      .from(companies)
      .where(inArray(companies.id, [aliceLtd, bobLtd]));
    expect(new Set(slugs.map((s) => s.slug)).size).toBe(2);
    const shared = await db
      .select({ userId: companyMemberships.userId })
      .from(companyMemberships)
      .where(inArray(companyMemberships.companyId, [aliceLtd, bobLtd]));
    const byUser = new Map<string, number>();
    for (const m of shared) byUser.set(m.userId, (byUser.get(m.userId) ?? 0) + 1);
    // Nobody, made up or not, is in both.
    expect([...byUser.values()].every((n) => n === 1)).toBe(true);
  });

  it("doesn't count as the person's own business", async () => {
    expect(await hasRealCompany(alice)).toBe(false);
  });

  it("doesn't stop them being invited to a real company", async () => {
    const real = await seedCompany(db, { name: "Real Customer Ltd" });
    realCompanyId = real.id;
    const [admin] = await db
      .insert(users)
      .values({ companyId: real.id, clerkUserId: "user_clerk_real_admin", email: "real.admin@example.com", role: "admin" })
      .returning();
    await db.insert(companyMemberships).values({ userId: admin!.id, companyId: real.id, role: "admin" });
    const form = new FormData();
    form.set("email", "bob@example.com");
    form.set("role", "admin");
    expect(await inviteUser(form)).toMatchObject({ ok: true, id: bob });
    // Bob already has an account, so no sign-up invitation is sent.
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(await hasRealCompany(bob)).toBe(true);
    const [row] = await db.select({ companyId: users.companyId }).from(users).where(eq(users.id, bob));
    expect(row!.companyId).toBe(real.id);
  });
});

async function copiesOf(userId: string) {
  return db
    .select({ id: companies.id, readyAt: companies.demoReadyAt })
    .from(companies)
    .where(eq(companies.demoOwnerUserId, userId));
}

describe("building a demo copy safely", () => {
  it("keeps to one copy of each business per person, even if two requests race", async () => {
    await expect(
      db.insert(companies).values({
        entityType: "limited_company",
        name: "Second copy",
        legalName: "Second copy",
        slug: "second-copy",
        isDemo: true,
        demoOwnerUserId: alice,
        demoExpiresAt: now,
      }),
    ).rejects.toThrow();
  });

  it("doesn't hand out a copy that's still being built, nor start a second", async () => {
    carol = await prospect("carol@example.com", "user_clerk_carol");
    await db.insert(companies).values({
      entityType: "limited_company",
      name: "Brightwater Advisory",
      legalName: "Brightwater Advisory Ltd",
      slug: "brightwater-copy-building",
      isDemo: true,
      demoOwnerUserId: carol,
      demoExpiresAt: new Date(now.getTime() + DEMO_COPY_DAYS * 86_400_000),
      createdAt: now,
    });
    expect(await findDemoCopy(carol, "ltd")).toBeNull();
    const again = await createDemoCopy({ ownerUserId: carol, story: "ltd", now });
    expect(again).toMatchObject({ ok: false, error: expect.stringMatching(/still being built/) });
    expect(await copiesOf(carol)).toHaveLength(1);
  });

  it("rebuilds a copy whose build was cut off part way", async () => {
    const [abandoned] = await copiesOf(carol);
    await db
      .update(companies)
      .set({ createdAt: new Date(now.getTime() - DEMO_BUILD_STALE_MS - 1000) })
      .where(eq(companies.id, abandoned!.id));
    const rebuilt = await createDemoCopy({ ownerUserId: carol, story: "ltd", now });
    expect(rebuilt).toMatchObject({ ok: true, created: true });
    const left = await copiesOf(carol);
    expect(left).toHaveLength(1);
    expect(left[0]!.id).not.toBe(abandoned!.id);
    expect(left[0]!.readyAt).not.toBeNull();
    expect((await findDemoCopy(carol, "ltd"))?.companyId).toBe(left[0]!.id);
  }, 300_000);

  it("limits how many copies one person can start, before they use up everyone's", async () => {
    const dave = await prospect("dave@example.com", "user_clerk_dave");
    for (let i = 0; i < DEMO_COPIES_PER_USER_PER_HOUR; i++) {
      await hitRateLimit(`demo-copy:user:${dave}`, { limit: DEMO_COPIES_PER_USER_PER_HOUR, windowSeconds: 3600 });
    }
    const refused = await createDemoCopy({ ownerUserId: dave, story: "ltd", now });
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/several demos/) });
    expect(await copiesOf(dave)).toEqual([]);
  });

  it("can be kept for longer, but only if it's a prospect's copy", async () => {
    const [before] = await db.select().from(companies).where(eq(companies.id, aliceLtd));
    const after = await extendDemoCopy(aliceLtd, 7, now);
    expect(after!.getTime() - before!.demoExpiresAt!.getTime()).toBe(7 * 86_400_000);
    expect(await extendDemoCopy(realCompanyId, 7, now)).toBeNull();
  });
});

describe("the demo funnel", () => {
  it("follows prospects from a demo copy to a business of their own, and paying", async () => {
    const started = new Date(now.getTime() - 86_400_000);
    await db.insert(auditLog).values(
      [alice, bob, bob, carol].map((actorUserId) => ({
        companyId: null,
        actorUserId,
        action: DEMO_COPY_CREATED_ACTION,
        entityType: "company",
        createdAt: started,
      })),
    );
    // Bob became admin of a real company after his demo, and it pays.
    await ensureCompanyBilling(realCompanyId);
    await db.update(companyBilling).set({ status: "active" }).where(eq(companyBilling.companyId, realCompanyId));
    expect(await getDemoFunnel(90, now)).toEqual({
      started: 4,
      prospects: 3,
      ownBusiness: 1,
      paying: 1,
      liveCopies: 4,
    });
    // Older starts fall outside the window.
    expect((await getDemoFunnel(90, new Date(now.getTime() + 120 * 86_400_000))).started).toBe(0);
  });
});

describe("demo copies expiring", () => {
  it("are deleted after their fortnight, while the people keep their accounts", async () => {
    const shared = await createDemoCompany({
      adminEmail: "shared.admin@example.com",
      accountantEmail: "shared.accountant@example.com",
    });
    // A copy whose owner's account has since been deleted still goes.
    await db.update(companies).set({ demoOwnerUserId: null }).where(eq(companies.id, bobLtd));
    const carolCopy = (await copiesOf(carol))[0]!.id;

    // Past even Alice's extended copy.
    const later = new Date(now.getTime() + (DEMO_COPY_DAYS + 8) * 86_400_000);
    const result = await expireDemoCopies(later);
    expect(result).toEqual({ deleted: 4, failed: 0 });

    // The shared demo has no expiry, so it stays.
    const left = await db
      .select({ id: companies.id })
      .from(companies)
      .where(inArray(companies.id, [aliceLtd, bobLtd, aliceSole, carolCopy, shared.companyId]));
    expect(left.map((c) => c.id)).toEqual([shared.companyId]);

    // Alice and Bob keep their accounts; Bob keeps his real company; Clerk isn't asked to delete anyone.
    const people = await db
      .select({ id: users.id, companyId: users.companyId })
      .from(users)
      .where(inArray(users.id, [alice, bob]));
    expect(people).toHaveLength(2);
    expect(people.find((p) => p.id === alice)!.companyId).toBeNull();
    expect(people.find((p) => p.id === bob)!.companyId).not.toBeNull();
    expect(clerk.deleteUser).not.toHaveBeenCalled();
    expect(clerk.revokeInvitation).not.toHaveBeenCalled();

    // The copies' made-up people go with them.
    const everyone = await db.select({ email: users.email }).from(users);
    expect(everyone.filter((u) => u.email.endsWith(`@${DEMO_CHARACTER_DOMAIN}`))).toEqual([]);
  }, 300_000);
});
