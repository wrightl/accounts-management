import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, recurringInvoices, users } from "@/db/schema";
import {
  createRecurringInvoice,
  setRecurringInvoiceEnabled,
  updateRecurringInvoice,
} from "@/actions/recurring-invoices";
import {
  parseRecurringInvoiceInput,
  recurringInvoiceRawFromFormData,
  storedAnchorMonth,
} from "@/lib/recurring-invoices/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T,>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_1", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@example.com" },
    firstName: "Owner",
    lastName: "One",
    publicMetadata: {},
  })),
}));

// Mid-December, so a quarterly schedule picked as "April" first runs in January.
const NOW = new Date("2026-12-10T12:00:00Z");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let clientId: string;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db)).id;
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_1",
    email: "owner@example.com",
    name: "Owner",
    role: "admin",
  });
  const [client] = await db
    .insert(clients)
    .values({ companyId, name: "Retainer Co", email: "ap@retainer.test" })
    .returning();
  clientId = client.id;
});

afterEach(async () => {
  vi.useRealTimers();
  setTestDb(null);
  await ctx.client.close();
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set("name", "Retainer");
  data.set("clientId", clientId);
  data.set("dayOfMonth", "15");
  data.set("onGenerate", "draft");
  data.set(
    "linesJson",
    JSON.stringify([{ description: "Support", quantity: 1, unitPricePounds: "300" }]),
  );
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function template(id: string) {
  const [row] = await db
    .select()
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.id, id), eq(recurringInvoices.companyId, companyId)));
  return row;
}

async function create(fields: Record<string, string>): Promise<string> {
  const result = await createRecurringInvoice(form(fields));
  if (!result.ok || !result.id) throw new Error(`create failed: ${JSON.stringify(result)}`);
  return result.id;
}

describe("recurring invoice form validation", () => {
  const parse = (fields: Record<string, string>) =>
    parseRecurringInvoiceInput(recurringInvoiceRawFromFormData(form(fields)));

  it("asks which months a quarterly schedule runs in", () => {
    const result = parse({ frequency: "quarterly", anchorMonth: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors?.anchorMonth).toBe("Choose which months it runs in");
  });

  it("asks which month a yearly schedule invoices in", () => {
    const result = parse({ frequency: "yearly" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors?.anchorMonth).toBe("Choose the month to invoice in");
  });

  it("refuses a month outside 1 to 12", () => {
    const result = parse({ frequency: "yearly", anchorMonth: "13" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors?.anchorMonth).toBe("Choose a month");
  });

  it("refuses an unknown frequency", () => {
    const result = parse({ frequency: "weekly" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors?.frequency).toBe("Choose how often it repeats");
  });

  it("drops the month for monthly and stores quarterly months as 1 to 3", () => {
    const monthly = parse({ frequency: "monthly", anchorMonth: "5" });
    const quarterly = parse({ frequency: "quarterly", anchorMonth: "11" });
    const yearly = parse({ frequency: "yearly", anchorMonth: "11" });
    if (!monthly.ok || !quarterly.ok || !yearly.ok) throw new Error("expected valid input");
    expect(storedAnchorMonth(monthly.data)).toBeNull();
    expect(storedAnchorMonth(quarterly.data)).toBe(2);
    expect(storedAnchorMonth(yearly.data)).toBe(11);
  });
});

describe("creating quarterly and yearly recurring invoices", () => {
  it("runs a quarterly schedule picked as April from January when created in December", async () => {
    const id = await create({ frequency: "quarterly", anchorMonth: "4" });
    const row = await template(id);
    expect(row.frequency).toBe("quarterly");
    expect(row.anchorMonth).toBe(1);
    expect(row.nextRunOn).toBe("2027-01-15");
  });

  it("runs a yearly schedule in its month next year once this year's has passed", async () => {
    const id = await create({ frequency: "yearly", anchorMonth: "6" });
    const row = await template(id);
    expect(row.anchorMonth).toBe(6);
    expect(row.nextRunOn).toBe("2027-06-15");
  });

  it("stores no month for a monthly schedule", async () => {
    const id = await create({ frequency: "monthly", anchorMonth: "6" });
    const row = await template(id);
    expect(row.anchorMonth).toBeNull();
    expect(row.nextRunOn).toBe("2026-12-15");
  });
});

describe("recomputing the next run", () => {
  it("moves the next run when an edit changes monthly to yearly", async () => {
    const id = await create({ frequency: "monthly" });
    expect((await template(id)).nextRunOn).toBe("2026-12-15");

    const result = await updateRecurringInvoice(id, form({ frequency: "yearly", anchorMonth: "3" }));
    expect(result.ok).toBe(true);
    const row = await template(id);
    expect(row.frequency).toBe("yearly");
    expect(row.anchorMonth).toBe(3);
    expect(row.nextRunOn).toBe("2027-03-15");
  });

  it("skips the current quarter on edit when it already has an invoice", async () => {
    const id = await create({ frequency: "quarterly", anchorMonth: "3" });
    // March, June, September and December: this quarter starts in December.
    expect((await template(id)).nextRunOn).toBe("2026-12-15");
    await db
      .update(recurringInvoices)
      .set({ lastGeneratedAt: new Date("2026-12-01T09:00:00Z") })
      .where(and(eq(recurringInvoices.id, id), eq(recurringInvoices.companyId, companyId)));

    const result = await updateRecurringInvoice(id, form({ frequency: "quarterly", anchorMonth: "3" }));
    expect(result.ok).toBe(true);
    expect((await template(id)).nextRunOn).toBe("2027-03-15");
  });

  it("recomputes a stale next run on pause and resume using the schedule", async () => {
    const id = await create({ frequency: "quarterly", anchorMonth: "1" });
    await db
      .update(recurringInvoices)
      .set({ nextRunOn: "2026-02-15" })
      .where(and(eq(recurringInvoices.id, id), eq(recurringInvoices.companyId, companyId)));

    expect((await setRecurringInvoiceEnabled(id, false)).ok).toBe(true);
    let row = await template(id);
    expect(row.enabled).toBe(false);
    expect(row.nextRunOn).toBe("2027-01-15");

    await db
      .update(recurringInvoices)
      .set({ nextRunOn: "2026-02-15" })
      .where(and(eq(recurringInvoices.id, id), eq(recurringInvoices.companyId, companyId)));
    expect((await setRecurringInvoiceEnabled(id, true)).ok).toBe(true);
    row = await template(id);
    expect(row.enabled).toBe(true);
    expect(row.nextRunOn).toBe("2027-01-15");
  });
});
