import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  bankTransactions,
  clients,
  companies,
  companyMemberships,
  dataOnboarding,
  invoices,
  users,
} from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import {
  createFirstInvoice,
  finishFirstWin,
  inviteAccountant,
  skipFirstWin,
} from "@/actions/first-win";
import { bankPaymentCount, hasAccountant, offerFirstWin } from "@/lib/first-win/queries";
import { getDataOnboarding } from "@/lib/data-onboarding/queries";
import { HistoryChecklist } from "@/components/data-onboarding/history-checklist";
import { gettingStartedTag } from "@/lib/getting-started/queries";
import { updateTag } from "next/cache";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: <T,>(fn: T) => fn,
  updateTag: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/clerk-invite", () => ({ sendClerkInvitation: vi.fn(async () => ({ ok: true })) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_win", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@win.example" },
    firstName: "Owner",
    lastName: "Win",
    publicMetadata: {},
  })),
}));

const { default: WelcomePage } = await import("@/app/(app)/welcome/page");
const { FirstInvoiceForm } = await import("@/components/first-win/first-invoice-form");
const { AccountantInvite } = await import("@/components/first-win/accountant-invite");
const { FinishFirstWinButton } = await import("@/components/first-win/finish-button");

/** Every element in a rendered tree whose component is `type`, through async server components. */
async function findAll(node: unknown, type: unknown, out: ReactElement[] = []): Promise<ReactElement[]> {
  if (Array.isArray(node)) {
    for (const child of node) await findAll(child, type, out);
  } else if (isValidElement(node)) {
    if (node.type === type) out.push(node);
    const props = node.props as { children?: unknown };
    if (typeof node.type === "function" && node.type !== type) {
      // Render server components (async functions) to look inside them. A
      // client component with hooks can't be called here; its children are enough.
      try {
        const rendered = await (node.type as (p: unknown) => unknown)(node.props);
        await findAll(rendered, type, out);
        return out;
      } catch {
        // Fall through to the children.
      }
    }
    if (node.type !== type) await findAll(props.children, type, out);
  }
  return out;
}

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

async function setEntityType(entityType: "limited_company" | "sole_trader") {
  await db.update(companies).set({ entityType }).where(eq(companies.id, companyId));
}

async function audits(action: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, action)));
}

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db);
  companyId = company.id;
  await db.insert(users).values({
    companyId,
    clerkUserId: "user_clerk_win",
    email: "owner@win.example",
    name: "Owner Win",
    role: "admin",
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("Get paid", () => {
  const invoiceForm = {
    clientName: "Acme Ltd",
    clientEmail: "accounts@acme.example",
    description: "Website design in March",
    amount: "£1,200",
  };

  it("adds the client and a draft invoice from one form, and records the first win", async () => {
    const result = await createFirstInvoice(form(invoiceForm));
    expect(result).toMatchObject({ ok: true, href: expect.stringMatching(/^\/invoices\//) });

    const [client] = await db.select().from(clients).where(eq(clients.companyId, companyId));
    expect(client).toMatchObject({ name: "Acme Ltd", email: "accounts@acme.example" });
    const [invoice] = await db.select().from(invoices).where(eq(invoices.companyId, companyId));
    expect(invoice).toMatchObject({ clientId: client!.id, status: "draft", netPence: 120_000 });
    expect(result.ok && result.href).toBe(`/invoices/${invoice!.id}`);

    const [win] = await audits("onboarding.first_win");
    expect(win).toMatchObject({ entityId: invoice!.id, meta: { path: "get_paid" } });
    expect(await offerFirstWin(companyId)).toBe(false);
  });

  it("keeps pounds and pence exact", async () => {
    expect(await createFirstInvoice(form({ ...invoiceForm, amount: "1,234.56" }))).toMatchObject({ ok: true });
    const [invoice] = await db.select().from(invoices).where(eq(invoices.companyId, companyId));
    expect(invoice!.netPence).toBe(123_456);
  });

  it("makes one client and one invoice when sent twice", async () => {
    await Promise.all([createFirstInvoice(form(invoiceForm)), createFirstInvoice(form(invoiceForm))]);
    await createFirstInvoice(form(invoiceForm));
    expect(await db.select().from(clients).where(eq(clients.companyId, companyId))).toHaveLength(1);
    expect(await db.select().from(invoices).where(eq(invoices.companyId, companyId))).toHaveLength(1);
  });

  it("uses a client already there with the same name", async () => {
    await db.insert(clients).values({ companyId, name: "Acme Ltd", currency: "GBP" });
    expect(await createFirstInvoice(form(invoiceForm))).toMatchObject({ ok: true });
    expect(await db.select().from(clients).where(eq(clients.companyId, companyId))).toHaveLength(1);
    expect(await db.select().from(invoices).where(eq(invoices.companyId, companyId))).toHaveLength(1);
  });

  it("says what's missing, and makes nothing", async () => {
    const result = await createFirstInvoice(form({ clientName: "", clientEmail: "nope", description: "", amount: "lots" }));
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: {
        clientName: expect.any(String),
        clientEmail: expect.any(String),
        description: expect.any(String),
        amount: "Enter an amount in pounds, like 1,200",
      },
    });
    for (const amount of ["0", "1.005", "1e3", "0x10", "-5", "12.3.4"]) {
      expect(await createFirstInvoice(form({ ...invoiceForm, amount }))).toMatchObject({
        ok: false,
        fieldErrors: { amount: "Enter an amount in pounds, like 1,200" },
      });
    }
    expect(await db.select().from(clients).where(eq(clients.companyId, companyId))).toHaveLength(0);
    expect(await audits("onboarding.first_win")).toHaveLength(0);
  });

  it("isn't open to a role that can't add records", async () => {
    await db.update(users).set({ role: "pending" }).where(eq(users.clerkUserId, "user_clerk_win"));
    expect(await createFirstInvoice(form(invoiceForm))).toMatchObject({ ok: false });
    expect(await db.select().from(clients).where(eq(clients.companyId, companyId))).toHaveLength(0);
  });
});

async function addBankPayment(forCompany: string, externalId = "t1") {
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId: forCompany, name: `Current ${externalId}`, provider: "starling" })
    .returning();
  await db.insert(bankTransactions).values({
    bankAccountId: account!.id,
    externalId,
    bookedAt: "2026-12-01",
    amountPence: -2_500,
  });
}

describe("the bank paths", () => {
  it("can't be finished before the bank is in, whatever the page shows", async () => {
    // Another company's payments don't count.
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    await addBankPayment(other.id, "theirs");
    expect(await finishFirstWin("take_out")).toMatchObject({
      ok: false,
      error: "Bring in your bank first: connect it or upload a statement.",
    });
    expect(await audits("onboarding.first_win")).toHaveLength(0);
    expect(await offerFirstWin(companyId)).toBe(true);
  });

  it("end on Safe to pay for a limited company and the Income Tax estimate for a sole trader", async () => {
    await addBankPayment(companyId);
    expect(await finishFirstWin("take_out")).toMatchObject({ ok: true, href: "/safe-to-pay" });
    expect(await finishFirstWin("sort_bank")).toMatchObject({ ok: true, href: "/bookkeeper" });
    await setEntityType("sole_trader");
    expect(await finishFirstWin("take_out")).toMatchObject({ ok: true, href: "/income-tax" });
    // Only the first finish is recorded; finishing again still opens the result.
    expect((await audits("onboarding.first_win")).map((a) => (a.meta as { path: string }).path)).toEqual([
      "take_out",
    ]);
  });

  it("record one first win when two finishes arrive together", async () => {
    await addBankPayment(companyId);
    const results = await Promise.all([finishFirstWin("take_out"), finishFirstWin("sort_bank")]);
    expect(results).toEqual([
      expect.objectContaining({ ok: true, href: "/safe-to-pay" }),
      expect.objectContaining({ ok: true, href: "/bookkeeper" }),
    ]);
    expect(await audits("onboarding.first_win")).toHaveLength(1);
  });

  it("refuses anything that isn't a bank path", async () => {
    expect(await finishFirstWin("get_paid")).toMatchObject({ ok: false });
    expect(await finishFirstWin("anything")).toMatchObject({ ok: false });
    expect(await audits("onboarding.first_win")).toHaveLength(0);
  });

  it("count only the company's own bank payments", async () => {
    const [account] = await db
      .insert(bankAccounts)
      .values({ companyId, name: "Current", provider: "starling" })
      .returning();
    await db.insert(bankTransactions).values({
      bankAccountId: account!.id,
      externalId: "t1",
      bookedAt: "2026-12-01",
      amountPence: -2_500,
      counterparty: "Adobe",
    });
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const [theirs] = await db
      .insert(bankAccounts)
      .values({ companyId: other.id, name: "Theirs", provider: "starling" })
      .returning();
    await db.insert(bankTransactions).values([
      { bankAccountId: theirs!.id, externalId: "t2", bookedAt: "2026-12-01", amountPence: -900 },
      { bankAccountId: theirs!.id, externalId: "t3", bookedAt: "2026-12-02", amountPence: -800 },
    ]);
    expect(await bankPaymentCount(companyId)).toBe(1);
  });
});

describe("Skip and the way back", () => {
  it("only counts the company's own first win or skip", async () => {
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    await db.insert(auditLog).values([
      { companyId: other.id, action: "onboarding.first_win_skipped" },
      { companyId: other.id, action: "onboarding.first_win" },
    ]);
    expect(await offerFirstWin(companyId)).toBe(true);
  });

  it("offers the first step to a new company until it's skipped", async () => {
    expect(await offerFirstWin(companyId)).toBe(true);
    // Back to the rest of Getting started, which sends on to the dashboard if nothing is left.
    await expect(skipFirstWin()).rejects.toThrow("REDIRECT:/welcome");
    expect(await audits("onboarding.first_win_skipped")).toHaveLength(1);
    expect(updateTag).toHaveBeenCalledWith(gettingStartedTag(companyId));
    expect(await offerFirstWin(companyId)).toBe(false);
  });

  it("stops offering it 30 days after sign-up", async () => {
    await db
      .update(companies)
      .set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) })
      .where(eq(companies.id, companyId));
    expect(await offerFirstWin(companyId)).toBe(false);
  });
});

describe("the welcome page", () => {
  const page = (path?: string) => WelcomePage({ searchParams: Promise.resolve(path ? { path } : {}) });

  it("asks what would help most, with the accountant invite", async () => {
    const tree = await page();
    expect(await findAll(tree, AccountantInvite)).toHaveLength(1);
    expect(await findAll(tree, FirstInvoiceForm)).toHaveLength(0);
  });

  it("opens the one-screen invoice form on Get paid", async () => {
    expect(await findAll(await page("get_paid"), FirstInvoiceForm)).toHaveLength(1);
  });

  it("keeps the last step of a bank path closed until the bank is in", async () => {
    const [button] = await findAll(await page("take_out"), FinishFirstWinButton);
    expect(button!.props).toMatchObject({ path: "take_out", disabled: true });
  });

  it("leaves the accountant invite out once an accountant is invited", async () => {
    expect(await inviteAccountant(form({ email: "books@accountant.example" }))).toMatchObject({ ok: true });
    expect(await findAll(await page(), AccountantInvite)).toHaveLength(0);
  });

  it("shows the history checklist under the first step", async () => {
    const tree = await page();
    expect(await findAll(tree, HistoryChecklist)).toHaveLength(1);
  });

  it("drops the first step once it's skipped, and keeps the checklist", async () => {
    await expect(skipFirstWin()).rejects.toThrow("REDIRECT:/welcome");
    const tree = await page();
    expect(await findAll(tree, AccountantInvite)).toHaveLength(0);
    expect(await findAll(tree, HistoryChecklist)).toHaveLength(1);
  });

  it("says everything is done, rather than bouncing, when the first step and the checklist are both put away", async () => {
    await expect(skipFirstWin()).rejects.toThrow("REDIRECT:/welcome");
    await db.insert(dataOnboarding).values({ companyId, status: "dismissed" });
    const rendered = (await page()) as { props: unknown };
    expect(rendered.props).toEqual({ hidden: false });
  });

  it("doesn't open a first step for a company past its first 30 days", async () => {
    await db
      .update(companies)
      .set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) })
      .where(eq(companies.id, companyId));
    await expect(page("get_paid")).rejects.toThrow("REDIRECT:/dashboard");
  });

  it("still opens a first step on purpose after it's settled", async () => {
    await expect(skipFirstWin()).rejects.toThrow("REDIRECT:/welcome");
    expect(await findAll(await page("get_paid"), FirstInvoiceForm)).toHaveLength(1);
  });
});

describe("inviting the accountant", () => {
  it("invites them with the accountant role and ticks off the checklist step", async () => {
    await db.update(companies).set({
      businessProfile: { does: null, clients: null, paidBy: null, yearlyIncome: null },
    }).where(eq(companies.id, companyId));
    const before = await getDataOnboarding(companyId, "limited_company", "iso");
    expect(before.checklist.steps.find((s) => s.id === "accountant")?.state).toBe("todo");

    expect(await inviteAccountant(form({ email: "Books@Accountant.example", role: "admin" }))).toMatchObject({
      ok: true,
    });
    const [invited] = await db.select().from(users).where(eq(users.email, "books@accountant.example"));
    const [membership] = await db
      .select()
      .from(companyMemberships)
      .where(and(eq(companyMemberships.userId, invited!.id), eq(companyMemberships.companyId, companyId)));
    expect(membership!.role).toBe("accountant");

    const after = await getDataOnboarding(companyId, "limited_company", "iso");
    expect(after.checklist.steps.find((s) => s.id === "accountant")).toMatchObject({
      state: "done",
      detail: "Your accountant is invited",
    });
  });

  it("isn't open to someone who can't manage users", async () => {
    await db.update(users).set({ role: "accountant" }).where(eq(users.clerkUserId, "user_clerk_win"));
    expect(await inviteAccountant(form({ email: "books@accountant.example" }))).toMatchObject({ ok: false });
    expect(await db.select().from(users).where(eq(users.email, "books@accountant.example"))).toHaveLength(0);
  });

  it("doesn't count another company's accountant", async () => {
    const other = await seedCompany(db, { name: "Other Co", slug: "other-co" });
    const [theirs] = await db
      .insert(users)
      .values({ companyId: other.id, email: "theirs@accountant.example", role: "accountant" })
      .returning();
    await db.insert(companyMemberships).values({ userId: theirs!.id, companyId: other.id, role: "accountant" });
    expect(await hasAccountant(companyId)).toBe(false);
    expect(await hasAccountant(other.id)).toBe(true);
  });

  it("checks the email address", async () => {
    expect(await inviteAccountant(form({ email: "not an email" }))).toMatchObject({
      ok: false,
      fieldErrors: { email: expect.any(String) },
    });
  });
});
