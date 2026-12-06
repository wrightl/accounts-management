import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, expenses, invoices, monthlySummaries, notifications, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { makeMonthSummary, latestMonthSummary, runMonthlySummaries } from "@/lib/month-summary/summaries";
import { numbersIn, pounds, type MonthFigures } from "@/lib/month-summary/compose";

const ai = vi.hoisted(() => ({ configured: false, generateText: vi.fn(), notifyFails: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@/lib/ai/models", () => ({ BULK_MODEL: "test/bulk", aiGatewayConfigured: () => ai.configured }));
vi.mock("@/lib/notifications/create", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/notifications/create")>();
  return {
    ...real,
    notify: async (payload: Parameters<typeof real.notify>[0]) => {
      if (ai.notifyFails > 0) {
        ai.notifyFails -= 1;
        throw new Error("email provider down");
      }
      return real.notify(payload);
    },
  };
});
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: (opts: unknown) => ai.generateText(opts),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

beforeEach(async () => {
  ai.configured = false;
  ai.notifyFails = 0;
  ai.generateText.mockReset();
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, { name: "Ada Ltd", slug: "ada-ltd", createdAt: new Date("2020-01-01T00:00:00Z") });
  companyId = company.id;
  await db.insert(users).values({ companyId, clerkUserId: "clerk_ada", email: "ada@example.com", name: "Ada", role: "admin" });
  const [client] = await db.insert(clients).values({ companyId, name: "Acme" }).returning();
  await db.insert(invoices).values({
    companyId,
    clientId: client!.id,
    number: "INV-1",
    status: "sent",
    issueDate: "2026-11-10",
    dueDate: "2099-01-31",
    netPence: 840_000,
    vatPence: 168_000,
    grossPence: 1_008_000,
  });
  await db.insert(expenses).values({
    companyId,
    description: "Design software",
    category: "Software",
    status: "recorded",
    spentAt: "2026-11-12",
    amountPence: 120_000,
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function stored() {
  return db.select().from(monthlySummaries).where(eq(monthlySummaries.companyId, companyId));
}

async function sent() {
  return db.select().from(notifications).where(eq(notifications.type, "month.summary"));
}

/** The amounts and counts in the stored figures, written as the summary writes them. */
function givenNumbers(f: MonthFigures): Set<string> {
  return new Set([
    ...[f.inPence, f.outPence, f.profitPence, f.profitPence - f.previousProfitPence, f.outstandingPence, f.overduePence, f.topCost?.pence ?? 0].map(pounds),
    String(f.outstandingCount),
    ...(f.nextDeadline ? [String(Number(f.nextDeadline.dueDate.slice(8)))] : []),
  ]);
}

describe("explain my month", () => {
  it("is made from the same figures as Reports and the Overview, once", async () => {
    expect(await makeMonthSummary(companyId, "2026-11", "2026-12-02")).toBe("made");
    expect(await makeMonthSummary(companyId, "2026-11", "2026-12-02")).toBe("exists");

    const [row] = await stored();
    expect(row).toMatchObject({ month: "2026-11", source: "template" });
    expect(row!.text).toMatch(
      /^In November you earned £8,400 and spent £1,200, so you made £7,200\. That's £7,200 better than October\. Your biggest cost was software, at £1,200\. Clients still owe you £10,080 on 1 invoice, none of it late\. Next: /,
    );
    const notices = await sent();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: "Your November explained", body: row!.text, href: "/dashboard#month-summary" });
  });

  it("uses only the company's own books", async () => {
    const other = await seedCompany(db, { name: "Other Ltd", slug: "other-ltd", createdAt: new Date("2020-01-01T00:00:00Z") });
    const [otherClient] = await db.insert(clients).values({ companyId: other.id, name: "Big Co" }).returning();
    await db.insert(invoices).values({
      companyId: other.id,
      clientId: otherClient!.id,
      number: "INV-9",
      status: "sent",
      issueDate: "2026-11-15",
      dueDate: "2026-11-20",
      netPence: 5_000_000,
      vatPence: 1_000_000,
      grossPence: 6_000_000,
    });
    await db.insert(expenses).values({
      companyId: other.id,
      description: "Flights",
      category: "Travel",
      status: "recorded",
      spentAt: "2026-11-01",
      amountPence: 900_000,
    });

    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    const [row] = await stored();
    expect(row!.text).toMatch(/^In November you earned £8,400 and spent £1,200, so you made £7,200\..* Clients still owe you £10,080 on 1 invoice, none of it late\./);
    expect(row!.text).toContain("Your biggest cost was software, at £1,200.");
    expect(row!.text).not.toMatch(/Big Co|travel|£50,000|£60,000|£9,000/i);
  });

  it("is made once when two runs arrive together", async () => {
    const results = await Promise.all([
      makeMonthSummary(companyId, "2026-11", "2026-12-02"),
      makeMonthSummary(companyId, "2026-11", "2026-12-02"),
    ]);
    expect(results.sort()).toEqual(["exists", "made"]);
    expect(await stored()).toHaveLength(1);
    expect(await sent()).toHaveLength(1);
  });

  it("still sends the notification when the run that wrote it stopped before sending", async () => {
    ai.notifyFails = 1;
    await expect(makeMonthSummary(companyId, "2026-11", "2026-12-02")).rejects.toThrow("email provider down");
    expect(await stored()).toHaveLength(1);
    expect(await sent()).toHaveLength(0);

    expect(await runMonthlySummaries("2026-12-03")).toEqual({ made: 0, quiet: 0, failed: 0, deferred: 0 });
    const notices = await sent();
    expect(notices).toHaveLength(1);
    expect(notices[0]!.body).toBe((await stored())[0]!.text);

    await runMonthlySummaries("2026-12-04");
    expect(await sent()).toHaveLength(1);
  });

  it("uses the AI's wording when it keeps every figure in its place", async () => {
    ai.configured = true;
    ai.generateText.mockResolvedValue({
      text:
        "November went well: {money_in} came in and {money_out} went out, so you were {profit} ahead, {better_by} better than October. " +
        "Software was the biggest cost at {biggest_cost}. Clients still owe {owed_to_you} on {unpaid_invoices}.",
    });
    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    const [row] = await stored();
    expect(row!.source).toBe("ai");
    expect(row!.text).toMatch(
      /^November went well: £8,400 came in and £1,200 went out, so you were £7,200 ahead, £7,200 better than October\. Software was the biggest cost at £1,200\. Clients still owe £10,080 on 1 invoice\. Next: /,
    );
    // The AI was given the sentences with placeholders, not the figures or the books.
    const [[call]] = ai.generateText.mock.calls as [[{ prompt: string }]];
    expect(call.prompt).toMatch(/^In November you earned \{money_in\} and spent \{money_out\}/);
    expect(call.prompt).not.toMatch(/[\d£]/);
    for (const n of numbersIn(row!.text)) {
      expect(givenNumbers(row!.figures as unknown as MonthFigures)).toContain(n);
    }
  });

  it("keeps the fixed words when the AI swaps figures round", async () => {
    ai.configured = true;
    ai.generateText.mockResolvedValue({
      text:
        "November: {money_out} came in and {money_in} went out, so you were {profit} ahead, {better_by} better than October. " +
        "Software was the biggest cost at {biggest_cost}. Clients still owe {owed_to_you} on {unpaid_invoices}.",
    });
    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    const [row] = await stored();
    expect(row!.source).toBe("template");
    expect(row!.text).toMatch(/^In November you earned £8,400 and spent £1,200/);
  });

  it("keeps the fixed words when the AI adds a number, fails or isn't set up", async () => {
    ai.configured = true;
    ai.generateText.mockResolvedValue({ text: "You made £7,500 in November, up 12% on October." });
    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    expect((await stored())[0]).toMatchObject({ source: "template" });

    ai.generateText.mockRejectedValue(new Error("gateway down"));
    await makeMonthSummary(companyId, "2026-10", "2026-11-02");
    expect((await stored()).find((r) => r.month === "2026-10")).toMatchObject({ source: "template" });

    ai.configured = false;
    ai.generateText.mockClear();
    await makeMonthSummary(companyId, "2026-09", "2026-10-02");
    expect(ai.generateText).not.toHaveBeenCalled();
  });

  it("runs in the first week of the month, for companies that existed before it", async () => {
    const quiet = await seedCompany(db, { name: "Quiet Ltd", slug: "quiet-ltd", createdAt: new Date("2020-01-01T00:00:00Z") });
    await seedCompany(db, { name: "New Ltd", slug: "new-ltd", createdAt: new Date("2026-12-01T09:00:00Z") });

    expect(await runMonthlySummaries("2026-12-08")).toEqual({ made: 0, quiet: 0, failed: 0, deferred: 0 });
    expect(await runMonthlySummaries("2026-12-02")).toEqual({ made: 1, quiet: 1, failed: 0, deferred: 0 });
    expect(await runMonthlySummaries("2026-12-03")).toEqual({ made: 0, quiet: 1, failed: 0, deferred: 0 });
    expect(await sent()).toHaveLength(1);
    expect(await db.select().from(monthlySummaries).where(eq(monthlySummaries.companyId, quiet.id))).toHaveLength(0);
  });

  it("stops at its time budget, doing companies still without a summary first", async () => {
    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    // Set up after Ada, so it would come second if the order were by age alone.
    const bee = await seedCompany(db, { name: "Bee Ltd", slug: "bee-ltd", createdAt: new Date("2021-01-01T00:00:00Z") });
    await db.insert(expenses).values({
      companyId: bee.id,
      description: "Train",
      category: "Travel",
      status: "recorded",
      spentAt: "2026-11-05",
      amountPence: 5_000,
    });

    // The clock passes the budget after one company.
    const times = [0, 0, 1_000];
    const result = await runMonthlySummaries("2026-12-03", { budgetMs: 500, clock: () => times.shift() ?? 1_000 });
    expect(result).toEqual({ made: 1, quiet: 0, failed: 0, deferred: 1 });
    expect(await db.select().from(monthlySummaries).where(eq(monthlySummaries.companyId, bee.id))).toHaveLength(1);
  });

  it("shows last month's on the Overview through this month", async () => {
    await makeMonthSummary(companyId, "2026-11", "2026-12-02");
    expect(await latestMonthSummary(companyId, "2026-12-31")).toMatchObject({ monthName: "November" });
    expect(await latestMonthSummary(companyId, "2027-01-01")).toBeNull();
  });
});
