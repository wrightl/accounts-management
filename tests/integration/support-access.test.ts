import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, invoices, notifications, supportAccessGrants, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";

/** Who Clerk says is signed in, the browser's cookies and the request path. */
const req = vi.hoisted(() => ({
  clerkUserId: "user_admin_a",
  email: "admin@a.example",
  cookies: new Map<string, string>(),
  path: "/reports",
  /** Extra request headers, such as the ones a prefetch carries. */
  headers: {} as Record<string, string>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { name, value: req.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void req.cookies.set(name, value),
    delete: (name: string) => void req.cookies.delete(name),
  }),
  headers: async () => new Headers({ ...req.headers, "x-alfa-path": req.path }),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: req.clerkUserId, sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: req.email, verification: { status: "verified" } },
    firstName: "Test",
    lastName: "Person",
    publicMetadata: {},
  })),
}));
/** When on, `after` queues its task as it does in a request; when off it throws, as outside one. */
const afterTasks = vi.hoisted(() => ({ on: false, queue: [] as (() => Promise<void>)[] }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (task: () => Promise<void>) => {
      if (!afterTasks.on) throw new Error("`after` was called outside a request scope.");
      afterTasks.queue.push(task);
    },
  };
});
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
/** How many of the next calls to notify fail. */
const notifyFailures = vi.hoisted(() => ({ left: 0 }));
vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    notify: vi.fn(async (...args: Parameters<typeof actual.notify>) => {
      if (notifyFailures.left > 0) {
        notifyFailures.left -= 1;
        throw new Error("notify failed");
      }
      return actual.notify(...args);
    }),
  };
});

const { getCurrentUser, guardTenantPage, hasPermission, requirePermission } = await import("@/lib/auth");
const { requirePlatformAdmin } = await import("@/lib/platform");
const { SUPPORT_COOKIE, SUPPORT_READ_ONLY_ERROR, sealSupportCookie } = await import("@/lib/support/access");
const { exitSupportView, grantSupportAccessAction, openSupportView, revokeSupportAccessAction } = await import(
  "@/actions/support"
);
const { requireMobileAuth } = await import("@/lib/mobile-auth");
const { createInvoice } = await import("@/actions/invoices");
const { updateCompany } = await import("@/actions/settings");
const { submitVatReturnAction } = await import("@/actions/vat-returns");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyA: string;
let companyB: string;
let adminA: string;
let ops: string;

function signInAs(who: "adminA" | "adminB" | "ops") {
  const map = {
    adminA: ["user_admin_a", "admin@a.example"],
    adminB: ["user_admin_b", "admin@b.example"],
    ops: ["user_ops", "ops@alfa.example"],
  } as const;
  [req.clerkUserId, req.email] = map[who];
}

function durationForm(duration: string): FormData {
  const form = new FormData();
  form.set("duration", duration);
  form.set("reason", "VAT figures look wrong");
  return form;
}

async function grantAsAdminA(duration = "24h"): Promise<string> {
  signInAs("adminA");
  const result = await grantSupportAccessAction(durationForm(duration));
  expect(result.ok).toBe(true);
  return (result as { id: string }).id;
}

async function openAsOps(companyId: string) {
  signInAs("ops");
  return openSupportView(companyId);
}

async function auditActions(companyId: string): Promise<string[]> {
  const rows = await db.select().from(auditLog).where(eq(auditLog.companyId, companyId));
  return rows.map((r) => r.action);
}

beforeEach(async () => {
  notifyFailures.left = 0;
  afterTasks.on = false;
  afterTasks.queue = [];
  vi.stubEnv("SECRET_BOX_KEY", Buffer.alloc(32, 5).toString("base64"));
  req.cookies.clear();
  req.path = "/reports";
  req.headers = {};
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyA = (await seedCompany(db, { name: "Alpha Ltd", slug: "alpha" })).id;
  companyB = (await seedCompany(db, { name: "Beta Ltd", slug: "beta" })).id;
  const accepted = { termsAcceptedVersion: LEGAL_TERMS_VERSION, termsAcceptedAt: new Date() };
  [{ id: adminA }] = await db
    .insert(users)
    .values({ companyId: companyA, clerkUserId: "user_admin_a", email: "admin@a.example", name: "Ada", role: "admin", ...accepted })
    .returning({ id: users.id });
  await db
    .insert(users)
    .values({ companyId: companyB, clerkUserId: "user_admin_b", email: "admin@b.example", name: "Bo", role: "admin", ...accepted });
  [{ id: ops }] = await db
    .insert(users)
    .values({ clerkUserId: "user_ops", email: "ops@alfa.example", name: "Ops", isPlatformAdmin: true })
    .returning({ id: users.id });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  setTestDb(null);
  await ctx.client.close();
});

describe("granting and revoking", () => {
  it("lets a company admin grant 24 hours, then revoke it, with both audited", async () => {
    const before = Date.now();
    const id = await grantAsAdminA("24h");
    const [grant] = await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.id, id));
    expect(grant!.companyId).toBe(companyA);
    expect(grant!.grantedByUserId).toBe(adminA);
    expect(grant!.reason).toBe("VAT figures look wrong");
    const hours = (grant!.expiresAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);

    expect((await revokeSupportAccessAction()).ok).toBe(true);
    const [after] = await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.id, id));
    expect(after!.revokedAt).not.toBeNull();
    expect(await auditActions(companyA)).toEqual(
      expect.arrayContaining(["support.granted", "support.revoked"]),
    );
  });

  it("replaces a live grant rather than keeping two", async () => {
    const first = await grantAsAdminA("24h");
    await grantAsAdminA("7d");
    const live = await db
      .select()
      .from(supportAccessGrants)
      .where(and(eq(supportAccessGrants.companyId, companyA)));
    expect(live.find((g) => g.id === first)!.revokedAt).not.toBeNull();
    expect(live.filter((g) => !g.revokedAt)).toHaveLength(1);
  });

  it("refuses anyone but an admin, and a duration it doesn't offer", async () => {
    signInAs("ops");
    expect((await grantSupportAccessAction(durationForm("24h"))).ok).toBe(false);
    signInAs("adminA");
    expect((await grantSupportAccessAction(durationForm("forever"))).ok).toBe(false);
    expect(await db.select().from(supportAccessGrants)).toHaveLength(0);
  });
});

describe("opening a support view", () => {
  it("refuses when the company hasn't granted access", async () => {
    const result = await openAsOps(companyA);
    expect(result.ok).toBe(false);
    expect(req.cookies.has(SUPPORT_COOKIE)).toBe(false);
  });

  it("refuses anyone who isn't a platform admin", async () => {
    await grantAsAdminA();
    signInAs("adminB");
    expect((await openSupportView(companyA)).ok).toBe(false);
    expect(req.cookies.has(SUPPORT_COOKIE)).toBe(false);
  });

  it("gives the platform admin the company as a read-only accountant, logs each page and tells the admins once", async () => {
    await grantAsAdminA();
    expect((await openAsOps(companyA)).ok).toBe(true);

    const session = await getCurrentUser();
    expect(session).toMatchObject({ companyId: companyA, role: "accountant", localUserId: ops });
    expect(session!.support).toMatchObject({ companyId: companyA, companyName: "Alpha Ltd" });

    // Nothing written to the platform admin's own row.
    const [opsRow] = await db.select().from(users).where(eq(users.id, ops));
    expect(opsRow!.companyId).toBeNull();
    expect(opsRow!.role).toBe("pending");
    expect(opsRow!.isPlatformAdmin).toBe(true);

    const views = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyA), eq(auditLog.action, "support.view")));
    expect(views).toHaveLength(1);
    expect(views[0]!.meta).toEqual({ path: "/reports" });
    expect(views[0]!.actorUserId).toBe(ops);

    req.path = "/year-end";
    await getCurrentUser();
    const notes = await db.select().from(notifications).where(eq(notifications.companyId, companyA));
    expect(notes.filter((n) => n.type === "support.access.used")).toHaveLength(1);
    expect(notes[0]!.userId).toBe(adminA);
  });

  it("tells the admins on the next page if telling them fails the first time", async () => {
    await grantAsAdminA();
    notifyFailures.left = 1;
    await openAsOps(companyA);
    await getCurrentUser();
    const used = async () =>
      (await db.select().from(notifications).where(eq(notifications.companyId, companyA))).filter(
        (n) => n.type === "support.access.used",
      );
    expect(await used()).toHaveLength(0);
    const [grant] = await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.companyId, companyA));
    expect(grant!.firstUsedAt).toBeNull();

    req.path = "/year-end";
    await getCurrentUser();
    expect(await used()).toHaveLength(1);
  });

  it("logs a request that says it is a prefetch, since the browser sets that header", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    req.path = "/bank";
    req.headers = { "next-router-prefetch": "1", purpose: "prefetch" };
    await getCurrentUser();
    const views = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyA), eq(auditLog.action, "support.view")));
    expect(views.map((v) => v.meta)).toContainEqual({ path: "/bank" });
    const [grant] = await db.select().from(supportAccessGrants).where(eq(supportAccessGrants.companyId, companyA));
    expect(grant!.firstUsedAt).not.toBeNull();
  });

  it("logs a path once within a few minutes, and each different path", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    const paths = async () =>
      (
        await db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.companyId, companyA), eq(auditLog.action, "support.view")))
      ).map((v) => (v.meta as { path: string }).path);

    await getCurrentUser();
    await getCurrentUser();
    req.path = "/api/company/logo";
    await getCurrentUser();
    await getCurrentUser();
    expect((await paths()).filter((p) => p === "/reports")).toHaveLength(1);
    expect((await paths()).filter((p) => p === "/api/company/logo")).toHaveLength(1);

    // Outside the window the same path is logged again.
    await db
      .update(auditLog)
      .set({ createdAt: new Date(Date.now() - 10 * 60 * 1000) })
      .where(and(eq(auditLog.companyId, companyA), eq(auditLog.action, "support.view")));
    req.path = "/reports";
    await getCurrentUser();
    expect((await paths()).filter((p) => p === "/reports")).toHaveLength(2);
  });

  it("refuses the mobile API in a support view", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    const result = await requireMobileAuth("records:read");
    expect(result.ok).toBe(false);
    const response = (result as { ok: false; response: Response }).response;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, code: "support_view" });
  });

  it("tells the admins after the response, so the first page doesn't wait for the email", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    afterTasks.on = true;
    await getCurrentUser();
    const used = async () =>
      (await db.select().from(notifications).where(eq(notifications.companyId, companyA))).filter(
        (n) => n.type === "support.access.used",
      );
    // The view is logged during the request; the notice waits for the response.
    expect(await auditActions(companyA)).toContain("support.view");
    expect(await used()).toHaveLength(0);
    expect(afterTasks.queue.length).toBeGreaterThan(0);

    for (const task of afterTasks.queue.splice(0)) await task();
    expect(await used()).toHaveLength(1);
  });

  it("sees only view permissions", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    expect(await hasPermission("records:read")).toBe(true);
    expect(await hasPermission("filing:read")).toBe(true);
    expect(await hasPermission("reports:export")).toBe(false);
    expect(await hasPermission("books:lock")).toBe(false);
    expect(await hasPermission("queries:raise")).toBe(false);
    expect(await hasPermission("tax:prepare")).toBe(false);
    await expect(requirePermission("reports:export")).rejects.toThrow(/Forbidden/);
  });

  it("gives pages the same answer as the server, so they don't show what support can't use", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    const page = await guardTenantPage("records:read");
    expect(page.role).toBe("accountant");
    expect(page.allows("queries:read")).toBe(true);
    expect(page.allows("records:read")).toBe(true);
    // An accountant's role has these, but a support view doesn't.
    expect(page.allows("queries:raise")).toBe(false);
    expect(page.allows("accounts:write")).toBe(false);

    signInAs("adminA");
    req.cookies.clear();
    const own = await guardTenantPage("records:read");
    expect(own.allows("accounts:write")).toBe(true);
  });

  it("keeps the platform portal working as the platform admin", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    const own = await requirePlatformAdmin();
    expect(own.isPlatformAdmin).toBe(true);
    expect(own.role).toBe("pending");
    expect(own.companyId).toBeNull();
    expect(own.support).toBeNull();
  });

  it("gives the platform admin's own session when asked for it, as the mobile API does", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    const own = (await getCurrentUser({ support: false }))!;
    expect(own.isPlatformAdmin).toBe(true);
    expect(own.role).toBe("pending");
    expect(own.companyId).toBeNull();
    expect(own.support ?? null).toBeNull();
    expect((await getCurrentUser())!.companyId).toBe(companyA);
  });

  it("exits back to the company in the platform portal", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    expect(await exitSupportView()).toEqual({ href: `/platform/companies/${companyA}` });
    expect(req.cookies.has(SUPPORT_COOKIE)).toBe(false);
    expect((await getCurrentUser())!.companyId).toBeNull();
  });

  it("shows a platform admin who runs a company the customer's books, then their own again", async () => {
    // Ops also runs company B, so one account uses Alfa and the portal.
    await db.update(users).set({ companyId: companyB, role: "admin" }).where(eq(users.id, ops));
    signInAs("ops");
    expect(await getCurrentUser()).toMatchObject({ companyId: companyB, role: "admin", isPlatformAdmin: true });

    await grantAsAdminA();
    await openAsOps(companyA);
    expect(await getCurrentUser()).toMatchObject({ companyId: companyA, role: "accountant" });
    // The portal still acts as the platform admin, with their own company.
    expect(await requirePlatformAdmin()).toMatchObject({ companyId: companyB, role: "admin", support: null });

    await exitSupportView();
    expect(await getCurrentUser()).toMatchObject({ companyId: companyB, role: "admin", support: null });
  });
});

describe("support views are read-only", () => {
  beforeEach(async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
  });

  it("refuses creating an invoice", async () => {
    const form = new FormData();
    form.set("clientId", crypto.randomUUID());
    form.set("issueDate", "2026-03-01");
    form.set("linesJson", JSON.stringify([{ description: "Work", quantity: 1, unitPricePounds: "100.00" }]));
    expect(await createInvoice(form)).toEqual({ ok: false, error: SUPPORT_READ_ONLY_ERROR });
    expect(await db.select().from(invoices)).toHaveLength(0);
  });

  it("refuses saving settings", async () => {
    const form = new FormData();
    form.set("name", "Hijacked Ltd");
    form.set("legalName", "Hijacked Ltd");
    form.set("financialYearStartMonth", "4");
    form.set("invoiceNumberPrefix", "DD");
    form.set("quoteNumberPrefix", "Q");
    form.set("orderNumberPrefix", "O");
    form.set("invoicePaymentTermsDays", "14");
    form.set("defaultVatRate", "20");
    form.set("defaultMileageRatePence", "45");
    form.set("bankProvider", "other");
    form.set("bankName", "Test Bank");
    expect(await updateCompany(form)).toEqual({ ok: false, error: SUPPORT_READ_ONLY_ERROR });
  });

  it("refuses submitting to HMRC", async () => {
    const boxes = {
      vatDueSales: 0,
      vatDueAcquisitions: 0,
      totalVatDue: 0,
      vatReclaimedCurrPeriod: 0,
      netVatDue: 0,
      totalValueSalesExVAT: 0,
      totalValuePurchasesExVAT: 0,
      totalValueGoodsSuppliedExVAT: 0,
      totalAcquisitionsExVAT: 0,
    };
    const result = await submitVatReturnAction("2026-Q1", boxes as never, true);
    expect(result).toEqual({ ok: false, error: SUPPORT_READ_ONLY_ERROR });
  });

  it("refuses granting more access from inside the view", async () => {
    expect(await grantSupportAccessAction(durationForm("7d"))).toEqual({
      ok: false,
      error: SUPPORT_READ_ONLY_ERROR,
    });
  });
});

describe("when access ends", () => {
  it("falls back to the platform admin's own session once the grant expires", async () => {
    const id = await grantAsAdminA();
    await openAsOps(companyA);
    await db
      .update(supportAccessGrants)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(supportAccessGrants.id, id));
    const session = await getCurrentUser();
    expect(session).toMatchObject({ companyId: null, role: "pending", isPlatformAdmin: true, support: null });
  });

  it("falls back as soon as the admin revokes it", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    signInAs("adminA");
    await revokeSupportAccessAction();
    signInAs("ops");
    expect((await getCurrentUser())!.support).toBeNull();
  });
});

describe("a grant only ever opens its own company", () => {
  it("ignores a cookie that pairs company A's grant with company B", async () => {
    const grantId = await grantAsAdminA();
    req.cookies.set(
      SUPPORT_COOKIE,
      sealSupportCookie({ grantId, companyId: companyB, clerkUserId: "user_ops" }),
    );
    signInAs("ops");
    const session = await getCurrentUser();
    expect(session!.companyId).toBeNull();
    expect(session!.support).toBeNull();
  });

  it("ignores company A's cookie for a company B admin, and for another platform admin", async () => {
    await grantAsAdminA();
    await openAsOps(companyA);
    signInAs("adminB");
    expect((await getCurrentUser())!.companyId).toBe(companyB);

    await db.insert(users).values({
      clerkUserId: "user_ops_2",
      email: "ops2@alfa.example",
      name: "Ops 2",
      isPlatformAdmin: true,
    });
    req.clerkUserId = "user_ops_2";
    req.email = "ops2@alfa.example";
    expect((await getCurrentUser())!.support).toBeNull();
  });

  it("ignores a cookie that doesn't open", async () => {
    await grantAsAdminA();
    req.cookies.set(SUPPORT_COOKIE, "v1.not.a.real.cookie");
    signInAs("ops");
    expect((await getCurrentUser())!.support).toBeNull();
  });
});
