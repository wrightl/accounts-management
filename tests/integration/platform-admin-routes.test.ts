import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companyBilling, companyMemberships, users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { seedCompany } from "@/lib/test/seed-company";

/**
 * A platform admin with no company is sent to the portal; one who also runs a
 * company uses these pages like any customer. Each entry point is tested on
 * both sides of that line, so neither half can regress unnoticed.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_ops", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "ops@example.com", verification: { status: "verified" } },
    firstName: "Ops",
    lastName: "Admin",
    publicMetadata: {},
  })),
}));

// Building a demo writes years of books; only the guard in front of it is under test.
const demo = vi.hoisted(() => ({
  createDemoCopy: vi.fn(async () => ({ ok: true as const, companyId: "", created: false })),
  openDemoCopy: vi.fn(async () => {}),
}));
vi.mock("@/lib/demo/copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/demo/copy")>()),
  createDemoCopy: demo.createDemoCopy,
  openDemoCopy: demo.openDemoCopy,
}));

const { startDemoCopy } = await import("@/actions/demo");
const { default: DemoPage } = await import("@/app/demo/page");
const { default: SubscribePage } = await import("@/app/subscribe/page");
const { default: SubscribeReturnPage } = await import("@/app/subscribe/return/page");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let opsId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  vi.clearAllMocks();
  const [ops] = await db
    .insert(users)
    .values({
      clerkUserId: "user_clerk_ops",
      email: "ops@example.com",
      name: "Ops Admin",
      isPlatformAdmin: true,
      termsAcceptedVersion: LEGAL_TERMS_VERSION,
      termsAcceptedAt: new Date(),
    })
    .returning();
  opsId = ops.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

/** Make the platform admin the admin of a company whose paid plan isn't set up yet. */
async function giveOpsACompany() {
  const company = await seedCompany(db, { slug: "ops-co" });
  await db.update(users).set({ companyId: company.id, role: "admin" }).where(eq(users.id, opsId));
  await db.insert(companyMemberships).values({ userId: opsId, companyId: company.id, role: "admin" });
  await db.insert(companyBilling).values({
    companyId: company.id,
    plan: "essentials",
    status: "unpaid",
    billingInterval: "month",
  });
  return company.id;
}

const searchParams = (params: Record<string, string>) => ({ searchParams: Promise.resolve(params) });

describe("startDemoCopy", () => {
  it("refuses a platform admin with no company", async () => {
    const result = await startDemoCopy("ltd");
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/shared demo/) });
    expect(demo.createDemoCopy).not.toHaveBeenCalled();
  });

  it("builds a demo for a platform admin who runs a company", async () => {
    await giveOpsACompany();
    await expect(startDemoCopy("ltd")).rejects.toThrow("REDIRECT:/dashboard");
    expect(demo.createDemoCopy).toHaveBeenCalledWith({ ownerUserId: opsId, story: "ltd" });
  });
});

describe("/demo", () => {
  it("sends a platform admin with no company to the portal", async () => {
    await expect(DemoPage()).rejects.toThrow("REDIRECT:/platform");
  });

  it("shows the demo picker to a platform admin who runs a company", async () => {
    await giveOpsACompany();
    await expect(DemoPage()).resolves.toBeTruthy();
  });
});

describe("/subscribe", () => {
  it("sends a platform admin with no company to the portal", async () => {
    await expect(SubscribePage(searchParams({}))).rejects.toThrow("REDIRECT:/platform");
  });

  it("shows a platform admin who runs a company their billing", async () => {
    await giveOpsACompany();
    await expect(SubscribePage(searchParams({}))).resolves.toBeTruthy();
  });
});

describe("/subscribe/return", () => {
  it("sends a platform admin with no company to the portal", async () => {
    await expect(SubscribeReturnPage(searchParams({ checkout: "cancel" }))).rejects.toThrow(
      "REDIRECT:/platform",
    );
  });

  it("carries a platform admin who runs a company on with their checkout", async () => {
    await giveOpsACompany();
    await expect(SubscribeReturnPage(searchParams({ checkout: "cancel" }))).rejects.toThrow(
      "REDIRECT:/subscribe?checkout=cancel",
    );
  });
});
