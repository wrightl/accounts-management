import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { users } from "@/db/schema";

const clerk = vi.hoisted(() => ({ updateUser: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ users: { updateUser: clerk.updateUser } }),
}));

const { setOwnName } = await import("@/lib/users/own-name");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let userId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  clerk.updateUser.mockResolvedValue({});
  const [row] = await db
    .insert(users)
    .values({ clerkUserId: "user_clerk_1", email: "pat@example.com", name: null, role: "user" })
    .returning();
  userId = row!.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
  vi.clearAllMocks();
});

async function storedName() {
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return row!.name;
}

describe("setOwnName", () => {
  it("sets the name in Clerk and locally", async () => {
    await expect(setOwnName(userId, "Pat van Prospect")).resolves.toEqual({ ok: true, id: userId });
    expect(clerk.updateUser).toHaveBeenCalledWith("user_clerk_1", { firstName: "Pat", lastName: "van Prospect" });
    expect(await storedName()).toBe("Pat van Prospect");
  });

  it("keeps the local name when Clerk refuses, so the two don't disagree", async () => {
    clerk.updateUser.mockRejectedValue(new Error("nope"));
    const result = await setOwnName(userId, "Pat");
    expect(result.ok).toBe(false);
    expect(await storedName()).toBeNull();
  });

  it("does nothing when the name hasn't changed", async () => {
    await db.update(users).set({ name: "Pat" }).where(eq(users.id, userId));
    await expect(setOwnName(userId, "Pat")).resolves.toEqual({ ok: true, id: userId });
    expect(clerk.updateUser).not.toHaveBeenCalled();
  });
});
