import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { createTestDb } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));
vi.mock("@/lib/ai/models", () => ({ BULK_MODEL: "test/bulk", aiGatewayConfigured: () => false }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_page", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "page@example.com" },
    firstName: "Page",
    lastName: "Test",
    publicMetadata: {},
  })),
}));
const reportError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/errors/report", () => ({ reportError }));
const getTodayList = vi.hoisted(() => vi.fn());
vi.mock("@/lib/today/queries", async (original) => ({
  ...(await original<typeof import("@/lib/today/queries")>()),
  getTodayList,
}));

// The page's other reads are mocked too, so a failing Today list can't leave
// database queries running when the test closes the database.
vi.mock("@/lib/bookkeeper/categories", () => ({
  listCategorySuggestions: async () => [],
  countUncategorisedOutgoing: async () => 0,
}));
vi.mock("@/lib/bookkeeper/ask", async (original) => ({
  ...(await original<typeof import("@/lib/bookkeeper/ask")>()),
  questionsAskedToday: async () => 0,
}));
vi.mock("@/lib/bookkeeper/receipts", () => ({ listAiReceiptMatches: async () => [] }));
vi.mock("@/lib/settings/queries", () => ({ getCompanySettings: async () => ({ vatRegistered: false }) }));

const { default: BookkeeperPage } = await import("@/app/(app)/bookkeeper/page");
const { NextStep } = await import("@/components/today/next-step");

/** Every element in a rendered tree whose component is `type`. */
function findAll(node: unknown, type: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, type, out);
  } else if (isValidElement(node)) {
    if (node.type === type) out.push(node);
    findAll((node.props as { children?: unknown }).children, type, out);
  }
  return out;
}

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let companyId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  setTestDb(ctx.db as unknown as Database);
  const company = await seedCompany(ctx.db);
  companyId = company.id;
  await ctx.db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_page",
    email: "page@example.com",
    name: "Page Test",
    role: "admin",
  });
  getTodayList.mockReset();
  reportError.mockClear();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

const props = { searchParams: Promise.resolve({}) };

describe("the AI bookkeeper page's next step", () => {
  it("shows What should I do next? from the Today list", async () => {
    const list = { items: [], nextDeadline: null };
    getTodayList.mockResolvedValue(list);
    const page = await BookkeeperPage(props);
    const found = findAll(page, NextStep);
    expect(found).toHaveLength(1);
    expect((found[0]!.props as { list: unknown }).list).toBe(list);
    expect(getTodayList).toHaveBeenCalledWith(companyId, expect.any(String), expect.any(Function));
  });

  it("still renders, without the button, when the Today list fails, and reports it", async () => {
    getTodayList.mockRejectedValue(new Error("database went away"));
    const page = await BookkeeperPage(props);
    expect(findAll(page, NextStep)).toHaveLength(0);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ source: "bookkeeper.next_step", companyId }),
    );
  });
});
