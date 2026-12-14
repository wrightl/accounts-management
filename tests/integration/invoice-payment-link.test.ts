import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { clients, companies, invoices, users } from "@/db/schema";
import { sendInvoice } from "@/actions/invoices";
import { todayIsoDate } from "@/lib/dates";
import { sendEmail } from "@/lib/email";
import { addDays } from "@/lib/ledger/corporation-tax";
import { enqueueSendJob, processSendJob } from "@/lib/outbox";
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
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn(async () => ({ id: "email_1" })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let clientId: string;

beforeEach(async () => {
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
    .values({ companyId, name: "Client", email: "client@example.com" })
    .returning();
  clientId = client.id;
  vi.mocked(sendEmail).mockClear();
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function takeCardPayments() {
  await db
    .update(companies)
    .set({ stripeConnectAccountId: "acct_test", stripeConnectChargesEnabled: true })
    .where(eq(companies.id, companyId));
}

async function addSentInvoice() {
  const due = addDays(todayIsoDate(), -30);
  const [inv] = await db
    .insert(invoices)
    .values({
      companyId,
      clientId,
      number: "INV-1",
      status: "sent",
      issueDate: due,
      dueDate: due,
      netPence: 10_000,
      grossPence: 10_000,
    })
    .returning();
  return inv;
}

function lastEmail() {
  const calls = vi.mocked(sendEmail).mock.calls;
  const message = calls[calls.length - 1]![0];
  return { html: message.html ?? "", text: message.text ?? "" };
}

async function stored(id: string) {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
  return row.emailPaymentLink;
}

describe("online payment link in invoice emails", () => {
  it("leaves the link out by default when the company takes cards", async () => {
    await takeCardPayments();
    const inv = await addSentInvoice();
    expect((await sendInvoice(inv.id)).ok).toBe(true);
    const email = lastEmail();
    expect(email.html).not.toContain(inv.publicToken);
    expect(email.text).not.toContain(inv.publicToken);
    expect(await stored(inv.id)).toBe(false);
  });

  it("includes the pay link when asked", async () => {
    await takeCardPayments();
    const inv = await addSentInvoice();
    expect((await sendInvoice(inv.id, { paymentLink: true })).ok).toBe(true);
    const email = lastEmail();
    expect(email.html).toContain("View and pay online");
    expect(email.text).toContain(inv.publicToken);
    expect(await stored(inv.id)).toBe(true);
  });

  it("keeps the view link for a company without card payments", async () => {
    const inv = await addSentInvoice();
    expect((await sendInvoice(inv.id, { paymentLink: false })).ok).toBe(true);
    const email = lastEmail();
    expect(email.html).toContain("View online");
    expect(email.html).toContain(inv.publicToken);
    expect(await stored(inv.id)).toBe(true);
  });

  it("follows the choice in reminders", async () => {
    await takeCardPayments();
    const inv = await addSentInvoice();
    await sendInvoice(inv.id);
    const withoutJob = await enqueueSendJob("invoice_remind", companyId, inv.id, null, 7);
    expect((await processSendJob(withoutJob)).ok).toBe(true);
    expect(lastEmail().html).toContain("remains unpaid");
    expect(lastEmail().html).not.toContain(inv.publicToken);

    await sendInvoice(inv.id, { paymentLink: true });
    const withJob = await enqueueSendJob("invoice_remind", companyId, inv.id, null, 14);
    expect((await processSendJob(withJob)).ok).toBe(true);
    expect(lastEmail().html).toContain("View and pay online");
  });
});
