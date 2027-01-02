import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankTransactions, clients, invoices, payments, reconciliationMatches } from "@/db/schema";
import { suggestMatches } from "@/lib/bank/queries";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));

const RETAINER = 720_000;

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let clientId: string;
let accountId: string;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db)).id;
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Bank", provider: "starling" })
    .returning();
  accountId = account!.id;
  const [client] = await db
    .insert(clients)
    .values({ companyId, name: "Martin Okafor", companyName: "Okafor Consulting Ltd" })
    .returning();
  clientId = client!.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function invoice(number: string, status: "sent" | "paid", issueDate: string, dueDate: string) {
  const [inv] = await db
    .insert(invoices)
    .values({
      companyId,
      clientId,
      number,
      status,
      issueDate,
      dueDate,
      netPence: RETAINER,
      grossPence: RETAINER,
    })
    .returning();
  return inv!;
}

async function credit(externalId: string, bookedAt: string, reference: string) {
  const [tx] = await db
    .insert(bankTransactions)
    .values({ bankAccountId: accountId, externalId, bookedAt, amountPence: RETAINER, counterparty: "Martin Okafor", reference })
    .returning();
  return tx!;
}

/**
 * Last month's retainer: invoiced, paid late and that payment linked to its
 * bank line. Paid days before this month's money arrives, while this month's
 * invoice isn't due for weeks, so on dates the old payment scores higher.
 */
async function paidLastMonth(confirmed: boolean) {
  const inv = await invoice("BWA-0104", "paid", "2026-10-01", "2026-10-31");
  const [payment] = await db
    .insert(payments)
    .values({ invoiceId: inv.id, amountPence: RETAINER, receivedAt: new Date("2026-11-28T10:00:00Z"), reference: "BWA-0104" })
    .returning();
  const tx = await credit("tx-nov", "2026-11-28", "BWA-0104");
  await db
    .insert(reconciliationMatches)
    .values({ bankTransactionId: tx.id, matchType: "invoice_payment", paymentId: payment!.id, confirmed });
  return payment!;
}

describe("matching a retainer payment", () => {
  for (const confirmed of [true, false]) {
    it(`suggests the open invoice, not last month's ${confirmed ? "reconciled" : "suggested"} payment of the same amount`, async () => {
      await paidLastMonth(confirmed);
      const open = await invoice("BWA-0105", "sent", "2026-12-01", "2026-12-31");
      const tx = await credit("tx-dec", "2026-12-02", "BWA-0105");

      const suggestions = await suggestMatches(companyId);
      expect(suggestions).toEqual([
        expect.objectContaining({
          bankTransactionId: tx.id,
          matchType: "invoice_payment",
          target: expect.objectContaining({ invoiceId: open.id, invoiceNumber: "BWA-0105" }),
        }),
      ]);
    });
  }

  it("still suggests a recorded payment that no bank line has yet", async () => {
    const inv = await invoice("BWA-0104", "paid", "2026-10-01", "2026-10-31");
    const [payment] = await db
      .insert(payments)
      .values({ invoiceId: inv.id, amountPence: RETAINER, receivedAt: new Date("2026-11-28T10:00:00Z"), reference: "BWA-0104" })
      .returning();
    const tx = await credit("tx-nov", "2026-11-28", "BWA-0104");

    const suggestions = await suggestMatches(companyId);
    expect(suggestions).toEqual([
      expect.objectContaining({
        bankTransactionId: tx.id,
        target: expect.objectContaining({ paymentId: payment!.id }),
      }),
    ]);
  });
});

describe("matching when two open invoices are for the same amount", () => {
  /** Due sooner than the invoice being paid, and for another client. */
  async function otherInvoice() {
    const [other] = await db.insert(clients).values({ companyId, name: "Amelia Stone" }).returning();
    const mine = clientId;
    clientId = other!.id;
    const inv = await invoice("BWA-0103", "sent", "2026-11-03", "2026-12-03");
    clientId = mine;
    return inv;
  }
  const numbers = (found: Awaited<ReturnType<typeof suggestMatches>>) =>
    found.map((s) => [s.bankTransactionId, s.target.kind === "invoice_payment" ? s.target.invoiceNumber : null]);

  it("suggests the one the payment names, not the one due sooner", async () => {
    await otherInvoice();
    await invoice("BWA-0115", "sent", "2026-12-01", "2027-01-15");
    const tx = await credit("tx", "2026-12-02", "Inv BWA 0115 thanks");
    expect(numbers(await suggestMatches(companyId))).toEqual([[tx.id, "BWA-0115"]]);
  });

  it("suggests the next one when the best is already matched to another payment", async () => {
    await otherInvoice();
    const first = await credit("tx-1", "2026-12-02", "BWA-0103");
    expect(numbers(await suggestMatches(companyId))).toEqual([[first.id, "BWA-0103"]]);
    await invoice("BWA-0115", "sent", "2026-12-01", "2026-12-31");
    const second = await credit("tx-2", "2026-12-02", "Retainer");
    expect(numbers(await suggestMatches(companyId))).toEqual([[second.id, "BWA-0115"]]);
  });

  it("suggests each once when both payments arrive together", async () => {
    await otherInvoice();
    await invoice("BWA-0115", "sent", "2026-12-01", "2026-12-15");
    const [a, b] = [await credit("tx-1", "2026-12-02", "Retainer"), await credit("tx-2", "2026-12-02", "Retainer")];
    const found = numbers(await suggestMatches(companyId));
    expect(found.map(([id]) => id).sort()).toEqual([a.id, b.id].sort());
    expect(found.map(([, number]) => number).sort()).toEqual(["BWA-0103", "BWA-0115"]);
  });

  it("suggests nothing for a second payment naming an invoice already matched", async () => {
    await otherInvoice();
    await invoice("BWA-0115", "sent", "2026-12-01", "2026-12-15");
    await credit("tx-1", "2026-12-02", "BWA-0115");
    await suggestMatches(companyId);
    await credit("tx-2", "2026-12-02", "BWA-0115");
    expect(await suggestMatches(companyId)).toEqual([]);
  });

  it("doesn't take a payment short of the invoice it names for an overpayment of another", async () => {
    const other = await otherInvoice();
    await invoice("BWA-0115", "sent", "2026-12-01", "2026-12-15");
    await db.update(invoices).set({ netPence: 700_000, grossPence: 700_000 }).where(eq(invoices.id, other.id));
    const tx = await credit("tx", "2026-12-02", "BWA-0115");
    await db.update(bankTransactions).set({ amountPence: RETAINER - 800 }).where(eq(bankTransactions.id, tx.id));
    expect(await suggestMatches(companyId)).toEqual([]);
  });

  it("still suggests the invoice it names when it's overpaid a little", async () => {
    await otherInvoice();
    await invoice("BWA-0115", "sent", "2026-12-01", "2026-12-15");
    const tx = await credit("tx", "2026-12-02", "BWA-0115");
    await db.update(bankTransactions).set({ amountPence: RETAINER + 800 }).where(eq(bankTransactions.id, tx.id));
    expect(numbers(await suggestMatches(companyId))).toEqual([[tx.id, "BWA-0115"]]);
  });
});
