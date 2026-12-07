import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { chooseImportBank, getBankImportContext } from "@/actions/bank";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_1", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@example.com" },
    firstName: "Sam",
    lastName: "Owner",
    publicMetadata: {},
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db);
  companyId = company.id;
  // "user" can import (accounts:write) but can't manage settings.
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_1",
    email: "owner@example.com",
    name: "Sam",
    role: "user",
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function bankForm(bankProvider: string, bankName = ""): FormData {
  const form = new FormData();
  form.set("bankProvider", bankProvider);
  form.set("bankName", bankName);
  return form;
}

async function bankChosenAudits() {
  return db.select().from(auditLog).where(eq(auditLog.action, "settings.bank_chosen"));
}

async function companyBank(id = companyId) {
  const [row] = await db
    .select({ bankProvider: companies.bankProvider, bankName: companies.bankName })
    .from(companies)
    .where(eq(companies.id, id));
  return row;
}

describe("choosing the bank from the import dialog", () => {
  it("asks for the bank when none is chosen, then imports as the chosen one", async () => {
    const before = await getBankImportContext();
    expect(before).toMatchObject({ ok: false, needsBank: true });

    expect(await chooseImportBank(bankForm("lloyds"))).toMatchObject({ ok: true });
    expect(await companyBank()).toEqual({ bankProvider: "lloyds", bankName: "Lloyds" });
    expect(await bankChosenAudits()).toHaveLength(1);

    const after = await getBankImportContext();
    expect(after).toMatchObject({ ok: true, provider: "lloyds" });
  });

  it("keeps a bank that's already chosen", async () => {
    await db
      .update(companies)
      .set({ bankProvider: "starling", bankName: "Starling Bank" })
      .where(eq(companies.id, companyId));

    expect(await chooseImportBank(bankForm("lloyds"))).toMatchObject({ ok: true });
    expect((await companyBank()).bankProvider).toBe("starling");
    // Nothing changed, so nothing is audited.
    expect(await bankChosenAudits()).toHaveLength(0);
  });

  it("replaces a stored bank that isn't on the list, so the import can go ahead", async () => {
    await db
      .update(companies)
      .set({ bankProvider: "old-bank", bankName: null })
      .where(eq(companies.id, companyId));
    expect(await getBankImportContext()).toMatchObject({ ok: false, needsBank: true });

    expect(await chooseImportBank(bankForm("hsbc"))).toMatchObject({ ok: true });
    expect(await companyBank()).toEqual({ bankProvider: "hsbc", bankName: "HSBC" });
    expect(await getBankImportContext()).toMatchObject({ ok: true, provider: "hsbc" });
  });

  it("keeps an old bank name the import already reads", async () => {
    await db
      .update(companies)
      .set({ bankProvider: null, bankName: "Barclays Business" })
      .where(eq(companies.id, companyId));

    expect(await chooseImportBank(bankForm("lloyds"))).toMatchObject({ ok: true });
    expect(await companyBank()).toEqual({ bankProvider: null, bankName: "Barclays Business" });
    expect(await bankChosenAudits()).toHaveLength(0);
  });

  it("keeps the first of two choices that arrive together", async () => {
    const results = await Promise.all([
      chooseImportBank(bankForm("lloyds")),
      chooseImportBank(bankForm("monzo")),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    const { bankProvider } = await companyBank();
    expect(["lloyds", "monzo"]).toContain(bankProvider);
    // Whichever won stays: a third choice changes nothing.
    await chooseImportBank(bankForm("starling"));
    expect((await companyBank()).bankProvider).toBe(bankProvider);
    expect(await bankChosenAudits()).toHaveLength(1);
  });

  it("needs a name for another bank, and refuses one not on the list", async () => {
    expect(await chooseImportBank(bankForm("other"))).toMatchObject({
      ok: false,
      fieldErrors: { bankName: "Enter your bank name" },
    });
    expect(await chooseImportBank(bankForm("not-a-bank"))).toMatchObject({
      ok: false,
      fieldErrors: { bankProvider: "Choose a bank from the list" },
    });
    expect((await companyBank()).bankProvider).toBeNull();

    expect(await chooseImportBank(bankForm("other", "Metro Bank"))).toMatchObject({ ok: true });
    expect(await companyBank()).toEqual({ bankProvider: "other", bankName: "Metro Bank" });
  });

  it("only changes the company that's open", async () => {
    const other = await seedCompany(db, { name: "Other Ltd" });
    await chooseImportBank(bankForm("lloyds"));
    expect((await companyBank(other.id)).bankProvider).toBeNull();
  });
});
