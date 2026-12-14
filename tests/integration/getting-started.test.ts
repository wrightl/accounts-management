import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companyMemberships, dataOnboarding, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { hideGettingStarted, showGettingStarted } from "@/actions/getting-started";
import {
  getGettingStarted,
  getGettingStartedFlags,
  gettingStartedTag,
  isGettingStartedOpen,
} from "@/lib/getting-started/queries";
import { updateTag } from "next/cache";
import { reportError } from "@/lib/errors/report";
import DashboardPage from "@/app/(app)/dashboard/page";
import { MenuQuestionsCard } from "@/components/menu/menu-questions-card";

vi.mock("server-only", () => ({}));
// The cache passes calls through, and records how each was tagged.
const cacheTags = vi.hoisted(() => [] as string[][]);
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T,>(fn: T, _keys: string[], options?: { tags?: string[] }) => {
    cacheTags.push(options?.tags ?? []);
    return fn;
  },
  updateTag: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
// Lets a test make the Getting started check fail, as a database error would, or make the
// menu item's cached answer stale (still "open").
const failure = vi.hoisted(() => ({ gettingStarted: false, staleCacheOpen: false }));
vi.mock("@/lib/getting-started/queries", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/getting-started/queries")>();
  return {
    ...actual,
    getGettingStarted: (...args: Parameters<typeof actual.getGettingStarted>) =>
      failure.gettingStarted
        ? Promise.reject(new Error("database unavailable"))
        : actual.getGettingStarted(...args),
    isGettingStartedOpen: (...args: Parameters<typeof actual.isGettingStartedOpen>) =>
      failure.staleCacheOpen ? Promise.resolve(true) : actual.isGettingStartedOpen(...args),
  };
});
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard",
}));

/** Every element in a rendered tree whose component is `type`, through async server components. */
async function findAll(node: unknown, type: unknown, out: ReactElement[] = []): Promise<ReactElement[]> {
  if (Array.isArray(node)) {
    for (const child of node) await findAll(child, type, out);
  } else if (isValidElement(node)) {
    if (node.type === type) out.push(node);
    const props = node.props as { children?: unknown };
    if (typeof node.type === "function" && node.type !== type) {
      // A client component with hooks can't be called here; its children are enough.
      try {
        const rendered = await (node.type as (p: unknown) => unknown)(node.props);
        await findAll(rendered, type, out);
        return out;
      } catch {
        // Fall through to the children.
      }
    }
    if (node.type !== type) await findAll(props.children, type, out);
  }
  return out;
}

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

  it("doesn't start the checklist for the company when bringing it back before anyone has", async () => {
    await hideGettingStarted();
    expect(await showGettingStarted()).toMatchObject({ ok: true });
    expect(await db.select().from(dataOnboarding).where(eq(dataOnboarding.companyId, companyId))).toHaveLength(0);
    expect(await view(a)).toMatchObject({ visible: true, history: { status: "not_started" } });
  });

  it("leaves a finished checklist finished when brought back", async () => {
    await hideGettingStarted();
    await db.insert(dataOnboarding).values({ companyId, status: "completed", completedAt: new Date() });
    expect(await showGettingStarted()).toMatchObject({ ok: true });
    const [row] = await db.select().from(dataOnboarding).where(eq(dataOnboarding.companyId, companyId));
    expect(row!.status).toBe("completed");
    expect(await getGettingStartedFlags(a, companyId)).toEqual({ hidden: false });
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

describe("the menu item", () => {
  const open = (userId: string) =>
    isGettingStartedOpen({ userId, companyId, entityType: "limited_company" });

  it("is cached under the company's own tag, which bringing it back expires", async () => {
    cacheTags.length = 0;
    await open(a);
    expect(cacheTags).toEqual([[gettingStartedTag(companyId)]]);
    await hideGettingStarted();
    vi.mocked(updateTag).mockClear();
    await showGettingStarted();
    expect(updateTag).toHaveBeenCalledWith(gettingStartedTag(companyId));
    expect(updateTag).not.toHaveBeenCalledWith(gettingStartedTag(otherCompanyId));
  });

  it("follows the person's own hide and the company's progress", async () => {
    expect(await open(a)).toBe(true);
    await hideGettingStarted();
    expect(await open(a)).toBe(false);
    expect(await open(b)).toBe(true);
    await db.insert(auditLog).values({ companyId, action: "onboarding.first_win_skipped" });
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    expect(await open(b)).toBe(false);
  });
});

describe("the menu questions for someone who never answered them", () => {
  const dashboard = () => DashboardPage({ searchParams: Promise.resolve({}) });

  beforeEach(async () => {
    signedIn = "user_clerk_invited";
    await addPerson("user_clerk_invited", "user");
  });

  it("are on Getting started, not the dashboard, while Getting started is open", async () => {
    expect(await findAll(await dashboard(), MenuQuestionsCard)).toHaveLength(0);
  });

  it("come back to the dashboard once Getting started is hidden", async () => {
    await hideGettingStarted();
    expect(await findAll(await dashboard(), MenuQuestionsCard)).toHaveLength(1);
  });

  it("stay on the dashboard, and the failure is reported, when Getting started can't be checked", async () => {
    failure.gettingStarted = true;
    try {
      expect(await findAll(await dashboard(), MenuQuestionsCard)).toHaveLength(1);
      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({ source: "dashboard.getting_started", companyId }),
      );
    } finally {
      failure.gettingStarted = false;
    }
  });

  it("follow Getting started itself, not the menu item's cache, which may lag", async () => {
    await db.insert(auditLog).values({ companyId, action: "onboarding.first_win_skipped" });
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    failure.staleCacheOpen = true;
    try {
      expect(await findAll(await dashboard(), MenuQuestionsCard)).toHaveLength(1);
    } finally {
      failure.staleCacheOpen = false;
    }
  });

  it("come back to the dashboard once Getting started is finished for the company", async () => {
    await db.insert(auditLog).values({ companyId, action: "onboarding.first_win_skipped" });
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    expect(await findAll(await dashboard(), MenuQuestionsCard)).toHaveLength(1);
  });
});
