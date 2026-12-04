import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  clients,
  companies,
  companyMemberships,
  invoices,
  orderPaymentMilestones,
  orders,
  sendJobs,
  users,
} from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { addDays } from "@/lib/ledger/corporation-tax";
import { todayIsoDate } from "@/lib/dates";
import { can } from "@/lib/roles";
import { sendEmail } from "@/lib/email";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_quick", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "quick@example.com" },
    firstName: "Quick",
    lastName: "Person",
    publicMetadata: {},
  })),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
// Lets a test change the invoice after the reminder is claimed and before the outbox sends it.
const beforeSend = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }));
vi.mock("@/lib/outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/outbox")>();
  return {
    ...actual,
    processSendJob: async (jobId: string) => {
      const hook = beforeSend.run;
      beforeSend.run = null;
      if (hook) await hook();
      return actual.processSendJob(jobId);
    },
  };
});

const { getTodayCandidates } = await import("@/lib/today/queries");
const { sendInvoiceReminderNow } = await import("@/actions/invoice-chase");
const { getUpcomingDeadlines } = await import("@/lib/deadlines/queries");
const { recentlyReminded, reminderOutcome } = await import("@/lib/invoices/remind-now");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let userId: string;
const today = todayIsoDate();
const admin = (p: Parameters<typeof can>[1]) => can("admin", p);
const accountant = (p: Parameters<typeof can>[1]) => can("accountant", p);

async function overdue(
  number: string,
  opts: { email?: string | null; chase?: boolean; company?: string; daysLate?: number } = {},
) {
  const company = opts.company ?? companyId;
  const [client] = await db
    .insert(clients)
    .values({
      companyId: company,
      name: `Client ${number}`,
      email: opts.email === undefined ? "client@example.com" : opts.email,
    })
    .returning();
  const due = addDays(today, -(opts.daysLate ?? 10));
  const [inv] = await db
    .insert(invoices)
    .values({
      companyId: company,
      number,
      clientId: client!.id,
      status: "sent",
      issueDate: addDays(due, -30),
      dueDate: due,
      netPence: 50_000,
      vatPence: 0,
      grossPence: 50_000,
      chaseEnabled: opts.chase ?? true,
    })
    .returning();
  return inv!.id;
}

function chaseFor(candidates: Awaited<ReturnType<typeof getTodayCandidates>>, invoiceId: string) {
  return candidates.find((c) => c.key === `chase:${invoiceId}`);
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db, { name: "Quick Co" })).id;
  const [u] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_quick", email: "quick@example.com", name: "Quick", role: "admin" })
    .returning();
  userId = u!.id;
  await db.insert(companyMemberships).values({ userId, companyId, role: "admin" });
  vi.mocked(sendEmail).mockClear();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("one-tap actions on the Today list", () => {
  it("offers Send reminder only where a reminder can go", async () => {
    const ready = await overdue("INV-1");
    const noEmail = await overdue("INV-2", { email: null });
    const chaseOff = await overdue("INV-3", { chase: false });
    const candidates = await getTodayCandidates(companyId, admin, today);
    expect(chaseFor(candidates, ready)!.quick).toEqual({ type: "remind", invoiceId: ready });
    expect(chaseFor(candidates, noEmail)!.quick).toBeUndefined();
    expect(chaseFor(candidates, chaseOff)!.quick).toBeUndefined();
  });

  it("offers none to someone who can't change the books", async () => {
    await overdue("INV-1");
    const candidates = await getTodayCandidates(companyId, accountant, today);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.quick === undefined)).toBe(true);
  });

  it("offers Create invoice for a milestone ready to bill, and Already done for a deadline", async () => {
    const [client] = await db.insert(clients).values({ companyId, name: "Orders Ltd" }).returning();
    const [order] = await db
      .insert(orders)
      .values({
        companyId,
        number: "ORD-1",
        clientId: client!.id,
        status: "active",
        issueDate: today,
        netPence: 100_000,
        vatPence: 0,
        grossPence: 100_000,
      })
      .returning();
    const [milestone] = await db
      .insert(orderPaymentMilestones)
      .values({ orderId: order!.id, label: "Deposit", percentBasisPoints: 5000, dueInDays: 0, position: 0 })
      .returning();
    const candidates = await getTodayCandidates(companyId, admin, today);
    expect(candidates.find((c) => c.kind === "milestone")!.quick).toEqual({
      type: "invoice_milestone",
      orderId: order!.id,
      milestoneId: milestone!.id,
    });

    // Seen from a few days before the company's next deadline.
    const [next] = await getUpcomingDeadlines(companyId, 400, today);
    const onTheDay = await getTodayCandidates(companyId, admin, addDays(next!.dueDate, -5));
    const deadline = onTheDay.find((c) => c.key === `deadline:${next!.kind}:${next!.dueDate}`);
    expect(deadline!.quick).toEqual({ type: "deadline_done", deadlineKind: next!.kind, dueDate: next!.dueDate });
  });
});

describe("Send reminder", () => {
  it("emails the client, records it, and takes the item off Today for the day", async () => {
    const id = await overdue("INV-1");
    expect(await sendInvoiceReminderNow(id)).toEqual({ ok: true, id });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendEmail).mock.calls[0]![0]).toMatchObject({
      to: "client@example.com",
      subject: "Reminder: invoice INV-1 is overdue",
    });

    // Ten days late on the default schedule: this counts as the 7-day reminder.
    const jobs = await db.select().from(sendJobs).where(eq(sendJobs.invoiceId, id));
    expect(jobs).toMatchObject([{ kind: "invoice_remind", status: "sent", reminderStep: 7 }]);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "invoice.remind")));
    expect(entry!.meta).toMatchObject({ to: "client@example.com", step: 7, manual: true });

    const candidates = await getTodayCandidates(companyId, admin, today);
    expect(chaseFor(candidates, id)).toBeUndefined();
  });

  it("won't send twice in a day, even with a double tap", async () => {
    const id = await overdue("INV-1");
    expect((await sendInvoiceReminderNow(id)).ok).toBe(true);
    expect(await sendInvoiceReminderNow(id)).toEqual({
      ok: false,
      error: "A reminder went to them in the last day. Try again tomorrow.",
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("sends one email when two taps arrive at once", async () => {
    const id = await overdue("INV-1");
    const results = await Promise.all([sendInvoiceReminderNow(id), sendInvoiceReminderNow(id)]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const jobs = await db.select().from(sendJobs).where(eq(sendJobs.invoiceId, id));
    expect(jobs).toHaveLength(1);
  });

  it("sends a scheduled reminder that's waiting rather than queuing another", async () => {
    const id = await overdue("INV-1");
    await db.insert(sendJobs).values({ companyId, kind: "invoice_remind", invoiceId: id, status: "pending", reminderStep: 7 });
    expect((await sendInvoiceReminderNow(id)).ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(await db.select().from(sendJobs).where(eq(sendJobs.invoiceId, id))).toMatchObject([
      { status: "sent", reminderStep: 7 },
    ]);
    // The audit says which reminder went: the waiting job's step.
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "invoice.remind")));
    expect(entry!.meta).toMatchObject({ step: 7, manual: true });
  });

  it("says it will try again when the email fails, and doesn't claim it went", async () => {
    const id = await overdue("INV-1");
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error("mail server down"));
    expect(await sendInvoiceReminderNow(id)).toEqual({
      ok: false,
      error: "The reminder didn't go yet. Alfa will try again in a few minutes.",
    });
    expect(await db.select().from(sendJobs).where(eq(sendJobs.invoiceId, id))).toMatchObject([{ status: "pending" }]);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "invoice.remind")));
    expect(audits).toEqual([]);
  });

  it("reports nothing sent when chasing goes off, or the invoice is paid, just before it sends", async () => {
    for (const [change, error] of [
      [{ chaseEnabled: false }, "Chasing is off for this invoice. Turn it on to send a reminder."],
      [{ status: "paid" as const }, "That invoice has been paid."],
    ] as const) {
      const id = await overdue(`INV-${error.length}`);
      beforeSend.run = async () => {
        await db.update(invoices).set(change).where(eq(invoices.id, id));
      };
      expect(await sendInvoiceReminderNow(id)).toEqual({ ok: false, error });
    }
    expect(sendEmail).not.toHaveBeenCalled();
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "invoice.remind")));
    expect(audits).toEqual([]);
  });

  it("only reports success for a job that actually emailed the client", () => {
    expect(reminderOutcome({ status: "sent", lastError: null })).toEqual({ ok: true });
    expect(reminderOutcome({ status: "sent", lastError: "Skipped: invoice no longer outstanding" })).toEqual({
      ok: false,
      error: "That invoice has been paid.",
    });
    expect(reminderOutcome(undefined)).toMatchObject({ ok: false, error: expect.stringContaining("Chasing is off") });
    expect(reminderOutcome({ status: "failed", lastError: "bounced" })).toMatchObject({ ok: false });
  });

  it("doesn't use up a schedule step that has already gone", async () => {
    const id = await overdue("INV-1");
    await db.insert(sendJobs).values({
      companyId,
      kind: "invoice_remind",
      invoiceId: id,
      status: "sent",
      reminderStep: 7,
      sentAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    });
    expect((await sendInvoiceReminderNow(id)).ok).toBe(true);
    const manual = await db
      .select()
      .from(sendJobs)
      .where(and(eq(sendJobs.invoiceId, id), eq(sendJobs.actorUserId, userId)));
    expect(manual).toMatchObject([{ reminderStep: null, status: "sent" }]);
  });

  it("refuses what it can't chase, and another company's invoice", async () => {
    const cases: [string, string][] = [
      [await overdue("NOMAIL", { email: null }), "Client has no email address"],
      [await overdue("OFF", { chase: false }), "Chasing is off for this invoice. Turn it on to send a reminder."],
      [await overdue("SOON", { daysLate: -5 }), "That invoice isn't overdue yet."],
    ];
    const other = (await seedCompany(db, { name: "Other Co" })).id;
    cases.push([await overdue("THEIRS", { company: other }), "Invoice not found"]);
    cases.push(["not-an-id", "Invoice not found"]);
    for (const [id, error] of cases) {
      expect(await sendInvoiceReminderNow(id)).toEqual({ ok: false, error });
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("only counts the company's own reminder history", async () => {
    const id = await overdue("INV-1");
    expect((await sendInvoiceReminderNow(id)).ok).toBe(true);
    expect(await recentlyReminded(companyId, [id])).toEqual(new Set([id]));
    const other = (await seedCompany(db, { name: "Other Co" })).id;
    expect(await recentlyReminded(other, [id])).toEqual(new Set());
  });

  it("refuses someone who can't change the books", async () => {
    const id = await overdue("INV-1");
    await db.update(users).set({ role: "accountant" }).where(eq(users.id, userId));
    await db.update(companyMemberships).set({ role: "accountant" }).where(eq(companyMemberships.userId, userId));
    expect((await sendInvoiceReminderNow(id)).ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is refused for a suspended company", async () => {
    const id = await overdue("INV-1");
    await db.update(companies).set({ suspendedAt: new Date() }).where(eq(companies.id, companyId));
    expect((await sendInvoiceReminderNow(id)).ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
