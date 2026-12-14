import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, companyMemberships, expenses, invoices, todaySnoozes, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { addDays } from "@/lib/ledger/corporation-tax";
import { todayIsoDate } from "@/lib/dates";
import { can } from "@/lib/roles";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_today", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "today@example.com" },
    firstName: "Today",
    lastName: "Person",
    publicMetadata: {},
  })),
}));

const { getTodayList, getTodayCandidates, snoozeTodayItem } = await import("@/lib/today/queries");
const { snoozeTodayItemAction } = await import("@/actions/today");
const { GET: mobileToday, POST: mobileSnooze } = await import("@/app/api/mobile/today/route");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let otherCompanyId: string;
let meId: string;
let colleagueId: string;
let invoiceId: string;
const today = todayIsoDate();
const admin = (p: Parameters<typeof can>[1]) => can("admin", p);
// Filing deadlines depend on today's date, so a test of where other items rank
// leaves them out; one falling within the month would push an item off the list.
const adminNoFiling = (p: Parameters<typeof can>[1]) => p !== "filing:read" && admin(p);

async function addUser(company: string, email: string, clerkUserId: string, role: "admin" | "accountant" = "admin") {
  const [u] = await db
    .insert(users)
    .values({ companyId: company, clerkUserId, email, name: email.split("@")[0], role })
    .returning();
  await db.insert(companyMemberships).values({ userId: u!.id, companyId: company, role });
  return u!.id;
}

async function overdueInvoice(company: string, number: string, grossPence: number, daysLate: number) {
  const [client] = await db.insert(clients).values({ companyId: company, name: `Client ${number}` }).returning();
  const [inv] = await db
    .insert(invoices)
    .values({
      companyId: company,
      number,
      clientId: client!.id,
      status: "sent",
      issueDate: addDays(today, -daysLate - 30),
      dueDate: addDays(today, -daysLate),
      netPence: grossPence,
      vatPence: 0,
      grossPence,
    })
    .returning();
  return inv!.id;
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Today Co" })).id;
  otherCompanyId = (await seedCompany(db, { name: "Other Co" })).id;
  meId = await addUser(companyId, "today@example.com", "user_clerk_today");
  colleagueId = await addUser(companyId, "colleague@example.com", "user_clerk_colleague");

  invoiceId = await overdueInvoice(companyId, "INV-1", 120_000, 12);
  for (const description of ["Train", "Lunch"]) {
    await db.insert(expenses).values({
      companyId,
      description,
      spentAt: today,
      amountPence: 2_000,
      vatPence: 0,
      status: "pending",
    });
  }
  await db.insert(expenses).values({
    companyId,
    description: "Hotel",
    spentAt: today,
    amountPence: 15_000,
    vatPence: 0,
    status: "reimbursable",
    paidByUserId: colleagueId,
  });
  // Another company's overdue invoice must never show here.
  await overdueInvoice(otherCompanyId, "OTHER-1", 9_000_000, 60);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("the Today list", () => {
  it("puts the overdue invoice first, with one place to deal with each item", async () => {
    const { items } = await getTodayList(companyId, meId, adminNoFiling, today);
    expect(items.length).toBeLessThanOrEqual(3);
    expect(items[0]).toMatchObject({
      key: `chase:${invoiceId}`,
      title: "Chase Client INV-1 for £1,200.00",
      detail: "Invoice INV-1, 12 days late",
      href: `/invoices/${invoiceId}`,
    });
    const keys = items.map((i) => i.key);
    expect(keys).toContain("receipts");
    expect(items.find((i) => i.key === "receipts")!.title).toBe("Review 2 receipts");
  });

  it("only lists this company's records", async () => {
    const candidates = await getTodayCandidates(companyId, admin, today);
    expect(candidates.some((c) => c.title.includes("OTHER-1") || c.title.includes("£90,000"))).toBe(false);
    expect(candidates.filter((c) => c.kind === "chase")).toHaveLength(1);
  });

  it("only offers what the person's role can open", async () => {
    const accountant = await getTodayCandidates(companyId, (p) => can("accountant", p), today);
    // Accountants can't open orders, so no milestones; records and filing they can.
    expect(accountant.some((c) => c.kind === "milestone")).toBe(false);
    expect(accountant.some((c) => c.kind === "chase")).toBe(true);
    const nothing = await getTodayCandidates(companyId, () => false, today);
    expect(nothing).toEqual([]);
  });

  it("hides an item for one person until tomorrow when they say Not now", async () => {
    await snoozeTodayItem(companyId, meId, `chase:${invoiceId}`, today);
    const mine = await getTodayList(companyId, meId, admin, today);
    expect(mine.items.map((i) => i.key)).not.toContain(`chase:${invoiceId}`);
    // Someone else still sees it.
    const theirs = await getTodayList(companyId, colleagueId, admin, today);
    expect(theirs.items[0]!.key).toBe(`chase:${invoiceId}`);
    // Back tomorrow.
    const tomorrow = await getTodayList(companyId, meId, admin, addDays(today, 1));
    expect(tomorrow.items.map((i) => i.key)).toContain(`chase:${invoiceId}`);
  });

  it("a Not now in another company doesn't hide anything here", async () => {
    await db.insert(todaySnoozes).values({
      companyId: otherCompanyId,
      userId: meId,
      itemKey: "receipts",
      until: addDays(today, 1),
    });
    const { items } = await getTodayList(companyId, meId, adminNoFiling, today);
    expect(items.map((i) => i.key)).toContain("receipts");
  });

  it("saying Not now twice keeps one row", async () => {
    await snoozeTodayItem(companyId, meId, "receipts", today);
    await snoozeTodayItem(companyId, meId, "receipts", today);
    expect(await db.select().from(todaySnoozes)).toHaveLength(1);
  });

  it("says you're up to date when nothing is waiting, with the next deadline", async () => {
    const empty = (await seedCompany(db, { name: "Empty Co" })).id;
    // Without filing access there are no deadlines either.
    const noFiling = await getTodayList(empty, meId, (p) => p !== "filing:read" && admin(p), today);
    expect(noFiling).toEqual({ items: [], nextDeadline: null });

    // A new company still has filing deadlines worked out; once they're all
    // put off, the card names the next one instead.
    const candidates = await getTodayCandidates(empty, admin, today);
    expect(candidates.every((c) => c.kind === "deadline")).toBe(true);
    for (const c of candidates) await snoozeTodayItem(empty, meId, c.key, today);
    const list = await getTodayList(empty, meId, admin, today);
    expect(list.items).toEqual([]);
    expect(list.nextDeadline).not.toBeNull();
    expect(list.nextDeadline!.dueDate >= today).toBe(true);
  });
});

describe("Not now from the Overview and the app", () => {
  it("hides the item for the signed-in person", async () => {
    expect(await snoozeTodayItemAction("receipts")).toEqual({ ok: true });
    const { items } = await getTodayList(companyId, meId, admin, today);
    expect(items.map((i) => i.key)).not.toContain("receipts");
  });

  it("refuses anything that isn't a Today key", async () => {
    for (const bad of [null, 42, "", "DROP TABLE", "a:b:c:d"]) {
      expect(await snoozeTodayItemAction(bad)).toEqual({ ok: false, error: "We don't know that item." });
    }
    expect(await db.select().from(todaySnoozes)).toHaveLength(0);
  });

  it("serves the list and Not now to the mobile app", async () => {
    const res = await mobileToday();
    const body = (await res.json()) as {
      success: boolean;
      data: { items: { key: string; title: string; why: string }[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.items[0]!.key).toBe(`chase:${invoiceId}`);
    // "What should I do next?" on the phone: the first item, with why.
    expect(body.data.items[0]!.why).toMatch(/late/);

    const post = (key: unknown) =>
      mobileSnooze(
        new Request("http://localhost/api/mobile/today", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key }),
        }) as never,
      );
    expect((await post("nope!")).status).toBe(400);
    expect((await post(`chase:${invoiceId}`)).status).toBe(200);
    const after = (await (await mobileToday()).json()) as { data: { items: { key: string }[] } };
    expect(after.data.items.map((i) => i.key)).not.toContain(`chase:${invoiceId}`);
  });
});
