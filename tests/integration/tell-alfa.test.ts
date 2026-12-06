import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, bankAccounts, bankTransactions, clients, expenses, invoices, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { askBookkeeper, confirmTellAlfa, tellAlfa } from "@/actions/bookkeeper";
import { DAILY_QUESTION_LIMIT, questionsAskedToday } from "@/lib/bookkeeper/ask";
import { todayIsoDate } from "@/lib/dates";

const generateText = vi.fn();
let aiOn = true;

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: (opts: unknown) => generateText(opts),
}));
vi.mock("@/lib/ai/models", () => ({
  BULK_MODEL: "test/bulk",
  aiGatewayConfigured: () => aiOn,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T,>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_tell", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "tell@example.com" },
    firstName: "Tell",
    lastName: "Test",
    publicMetadata: {},
  })),
}));

type Tools = Record<string, { execute: (input: unknown) => Promise<unknown> }>;

const today = todayIsoDate();
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

async function setRole(role: "admin" | "pending") {
  await db.update(users).set({ role }).where(eq(users.clerkUserId, "user_clerk_tell"));
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db);
  companyId = company.id;
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_tell",
    email: "tell@example.com",
    name: "Tell Test",
    role: "admin",
  });
  await db.insert(clients).values({ companyId, name: "Acme Ltd", currency: "GBP" });
  generateText.mockReset();
  aiOn = true;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("Tell Alfa", () => {
  it("proposes an invoice without creating anything, then creates it once confirmed", async () => {
    generateText.mockImplementation(async (opts: { tools: Tools }) => {
      await opts.tools.list_clients!.execute({});
      await opts.tools.create_draft_invoice!.execute({
        client: "Acme Ltd",
        lines: [{ description: "March consultancy", unitPrice: 1200 }],
      });
      return { text: "I've put forward a draft invoice to Acme Ltd for you to check." };
    });

    const told = await tellAlfa("Invoice Acme Ltd £1,200 for March's consultancy");
    expect(told.ok).toBe(true);
    if (!told.ok) return;
    expect(told.message).toMatch(/put forward/);
    expect(told.proposals).toHaveLength(1);
    const [proposal] = told.proposals;
    expect(proposal!.title).toBe("Draft invoice");
    expect(proposal!.fields).toEqual(
      expect.arrayContaining([
        { label: "For", value: "Acme Ltd" },
        { label: "Before VAT", value: "£1,200.00" },
      ]),
    );
    expect(await db.select().from(invoices).where(eq(invoices.companyId, companyId))).toHaveLength(0);

    const created = await confirmTellAlfa({ tool: proposal!.tool, input: proposal!.input });
    expect(created).toMatchObject({ ok: true, href: expect.stringMatching(/^\/invoices\//) });
    const made = await db.select().from(invoices).where(eq(invoices.companyId, companyId));
    expect(made).toHaveLength(1);
    expect(made[0]!.status).toBe("draft");

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.entityId, made[0]!.id)));
    expect(audit!.meta).toMatchObject({ via: "tell_alfa" });
    const [tell] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "ai.tell")));
    expect(tell!.meta).toMatchObject({ ok: true, proposed: ["create_draft_invoice"] });
  });

  it("makes one record when Create draft is pressed twice", async () => {
    const input = { description: "Train to client", amount: 45, spentOn: today };
    const [first, second] = await Promise.all([
      confirmTellAlfa({ tool: "create_draft_reimbursement", input }),
      confirmTellAlfa({ tool: "create_draft_reimbursement", input }),
    ]);
    expect([first.ok, second.ok]).toContain(true);
    const again = await confirmTellAlfa({ tool: "create_draft_reimbursement", input });
    expect(again).toMatchObject({ ok: true, message: "Already created a moment ago." });
    expect(await db.select().from(expenses).where(eq(expenses.companyId, companyId))).toHaveLength(1);
  });

  it("checks the confirmed details again on the server", async () => {
    const bad = await confirmTellAlfa({ tool: "create_draft_expense", input: { description: "x", amount: -5 } });
    expect(bad).toEqual({ ok: false, error: "Some details didn't look right. Tell Alfa again." });
    const unknown = await confirmTellAlfa({ tool: "create_credit_note", input: {} });
    expect(unknown.ok).toBe(false);
    expect(await db.select().from(expenses).where(eq(expenses.companyId, companyId))).toHaveLength(0);
  });

  it("leaves out proposals that break the tool's rules", async () => {
    generateText.mockImplementation(async (opts: { tools: Tools }) => {
      const note = await opts.tools.create_draft_expense!.execute({ description: "Lunch", amount: 0 });
      expect(note).toMatchObject({ proposed: false });
      return { text: "How much was it?" };
    });
    const told = await tellAlfa("I bought lunch");
    expect(told).toEqual({ ok: true, message: "How much was it?", proposals: [] });
  });

  it("shows bank payments by payee and only finds the company's own", async () => {
    const [account] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Current", provider: "starling" })
      .returning();
    const [payment] = await db
      .insert(bankTransactions)
      .values({ bankAccountId: account!.id, externalId: "t1", bookedAt: today, amountPence: -2_500, counterparty: "Adobe" })
      .returning();
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const [otherAccount] = await db
      .insert(bankAccounts)
      .values({ companyId: other.id, name: "Theirs", provider: "starling" })
      .returning();
    const [theirs] = await db
      .insert(bankTransactions)
      .values({ bankAccountId: otherAccount!.id, externalId: "t2", bookedAt: today, amountPence: -900, counterparty: "Secret" })
      .returning();

    generateText.mockImplementation(async (opts: { tools: Tools }) => {
      await opts.tools.categorise_bank_payments!.execute({
        payments: [
          { id: payment!.id, category: "software" },
          { id: theirs!.id, category: "travel" },
        ],
      });
      return { text: "Here are the categories to check." };
    });
    const told = await tellAlfa("Adobe is software");
    if (!told.ok) throw new Error(told.error);
    const labels = told.proposals[0]!.fields.map((f) => f.label);
    expect(labels[0]).toMatch(/^Adobe, .*£25\.00$/);
    expect(labels[1]).toBe("A payment Alfa couldn't find");
    expect(labels.join(" ")).not.toContain("Secret");
  });

  it("isn't available to a role that can't add records", async () => {
    await setRole("pending");
    expect((await tellAlfa("Invoice Acme £100")).ok).toBe(false);
    expect(
      (await confirmTellAlfa({ tool: "create_draft_expense", input: { description: "Pens", amount: 5 } })).ok,
    ).toBe(false);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("shares the daily AI limit with questions", async () => {
    await db.insert(auditLog).values(
      Array.from({ length: DAILY_QUESTION_LIMIT - 1 }, () => ({ companyId, action: "ai.ask" })),
    );
    generateText.mockResolvedValue({ text: "How much was it?" });
    expect((await tellAlfa("I bought pens")).ok).toBe(true);
    expect(await questionsAskedToday(companyId)).toBe(DAILY_QUESTION_LIMIT);
    const refused = await tellAlfa("I bought paper");
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/used its 40 AI questions/) });
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it("lets only one of several messages sent together take the last AI question", async () => {
    await db.insert(auditLog).values(
      Array.from({ length: DAILY_QUESTION_LIMIT - 1 }, () => ({ companyId, action: "ai.ask" })),
    );
    generateText.mockResolvedValue({ text: "How much was it?" });
    const results = await Promise.all([
      tellAlfa("I bought pens"),
      tellAlfa("I bought paper"),
      tellAlfa("I bought ink"),
      askBookkeeper("What's our profit today?"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(await questionsAskedToday(companyId)).toBe(DAILY_QUESTION_LIMIT);
  });

  it("gives the question back when the model call fails", async () => {
    generateText.mockRejectedValue(new Error("Model unavailable"));
    expect(await tellAlfa("I bought pens")).toMatchObject({ ok: false });
    expect(await questionsAskedToday(companyId)).toBe(0);
    const [failed] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "ai.tell_failed")));
    expect(failed!.meta).toMatchObject({ text: "I bought pens", ok: false });
  });
});
