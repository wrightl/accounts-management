import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import type { Database } from "@/db";
import { companyMemberships, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { parseEnabledFeatures } from "@/lib/menu/features";
import { migration } from "@/db/data-migrations/0008_menu_reports_year_end";

let db: TestDatabase["db"];
let companyId: string;

async function member(email: string, menuFeatures: string[] | null): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: `clerk_${email}`, email, name: email, role: "admin" })
    .returning({ id: users.id });
  const [row] = await db
    .insert(companyMemberships)
    .values({ userId: user!.id, companyId, role: "admin", menuFeatures })
    .returning({ id: companyMemberships.id });
  return row!.id;
}

async function menuOf(id: string) {
  const [row] = await db
    .select({ menuFeatures: companyMemberships.menuFeatures })
    .from(companyMemberships)
    .where(eq(companyMemberships.id, id));
  return row!.menuFeatures;
}

const run = () => migration.up({ db: db as unknown as Database, queueEffect: () => {} });

beforeEach(async () => {
  db = (await createTestDb()).db;
  companyId = (await seedCompany(db)).id;
});

describe("0008_menu_reports_year_end", () => {
  it("keeps Reports and Year end for people who had saved a menu", async () => {
    const saved = await member("saved@example.com", ["quotes", "orders"]);
    await run();
    expect(parseEnabledFeatures(await menuOf(saved))).toEqual(
      expect.arrayContaining(["quotes", "orders", "reports", "yearEnd"]),
    );
  });

  it("leaves people who never saved a menu showing everything", async () => {
    const never = await member("never@example.com", null);
    await run();
    expect(await menuOf(never)).toBeNull();
  });

  it("adds nothing twice, so running it again changes nothing", async () => {
    const partial = await member("partial@example.com", ["reports"]);
    await run();
    await run();
    const menu = (await menuOf(partial))!;
    expect([...menu].sort()).toEqual(["reports", "yearEnd"]);
  });
});
