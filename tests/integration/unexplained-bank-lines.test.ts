import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankTransactions, companies, reconciliationMatches } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));

const { getUnexplainedBankLines } = await import("@/lib/bank/unexplained");
const { clearBankCreditExplanation, explainBankCredits } = await import("@/lib/bank/queries");
const { getProfitAndLoss } = await import("@/lib/reports/queries");

const RANGE = { from: "2026-04-06", to: "2026-07-05" };

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function company(slug: string) {
  const { id: companyId } = await seedCompany(db, { slug });
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId, name: "Current account", provider: "starling" })
    .returning();
  const line = async (amountPence: number, bookedAt = "2026-05-01") => {
    const [tx] = await db
      .insert(bankTransactions)
      .values({
        bankAccountId: account.id,
        externalId: `tx-${Math.random()}`,
        bookedAt,
        amountPence,
        counterparty: "A payee",
      })
      .returning();
    return tx.id;
  };
  return { companyId, line };
}

describe("bank lines with no explanation", () => {
  it("covers only this company's unmatched lines in the period, edges included", async () => {
    const mine = await company("mine");
    const theirs = await company("theirs");
    const first = await mine.line(-1_000, RANGE.from);
    const last = await mine.line(-2_000, RANGE.to);
    await mine.line(-4_000, "2026-04-05");
    await mine.line(-8_000, "2026-07-06");
    await mine.line(500);
    await theirs.line(-9_000);
    const explained = await mine.line(-3_000);
    await explainBankCredits(mine.companyId, [explained], { matchType: "transfer" });

    const lines = await getUnexplainedBankLines(mine.companyId, RANGE, 20);
    expect(lines.payments.map((p) => [p.bankTransactionId, p.amountPence])).toEqual([
      [first, 1_000],
      [last, 2_000],
    ]);
    expect(lines.out).toEqual({ count: 2, pence: 3_000 });
    expect(lines.in).toEqual({ count: 1, pence: 500 });
  });

  it("flags a payment with a suggested match, and puts locked ones last", async () => {
    const { companyId, line } = await company("mine");
    const locked = await line(-1_000, "2026-04-10");
    const suggested = await line(-2_000, "2026-05-10");
    await db
      .insert(reconciliationMatches)
      .values({ bankTransactionId: suggested, matchType: "expense", confirmed: false });
    await db.update(companies).set({ booksLockedThrough: "2026-04-30" }).where(eq(companies.id, companyId));

    const { payments } = await getUnexplainedBankLines(companyId, RANGE, 20);
    expect(payments.map((p) => [p.bankTransactionId, p.hasSuggestion, p.locked])).toEqual([
      [suggested, true, false],
      [locked, false, true],
    ]);
    // The limit shortens the list, not the totals.
    const short = await getUnexplainedBankLines(companyId, RANGE, 1);
    expect(short.payments).toHaveLength(1);
    expect(short.out.count).toBe(2);
  });
});

describe("explaining money out", () => {
  it("marks several payments as tax or loan without touching profit, and can be cleared", async () => {
    const { companyId, line } = await company("mine");
    const ids = [await line(-1_000), await line(-2_000)];
    const { matchIds } = await explainBankCredits(companyId, ids, { matchType: "tax_or_loan" });

    expect((await getUnexplainedBankLines(companyId, RANGE, 20)).out.count).toBe(0);
    const pnl = await getProfitAndLoss(companyId, RANGE.from, RANGE.to);
    expect([pnl.expensePence, pnl.otherIncomePence]).toEqual([0, 0]);

    await clearBankCreditExplanation(companyId, matchIds[0]);
    expect((await getUnexplainedBankLines(companyId, RANGE, 20)).out.count).toBe(1);
  });

  it("refuses other income for money out, another company's payment, and one already explained", async () => {
    const mine = await company("mine");
    const theirs = await company("theirs");
    const id = await mine.line(-1_000);
    const other = await theirs.line(-1_000);

    await expect(
      explainBankCredits(mine.companyId, [id], { matchType: "other_income", incomeCategory: "Interest" }),
    ).rejects.toThrow("Only incoming credits");
    await expect(explainBankCredits(mine.companyId, [id, other], { matchType: "transfer" })).rejects.toThrow(
      "Bank transaction not found",
    );
    await explainBankCredits(mine.companyId, [id], { matchType: "transfer" });
    await expect(explainBankCredits(mine.companyId, [id], { matchType: "tax_or_loan" })).rejects.toThrow(
      "already reconciled",
    );
  });

  it("explains a payment once when two people do it together", async () => {
    const { companyId, line } = await company("mine");
    const id = await line(-1_000);
    const results = await Promise.allSettled([
      explainBankCredits(companyId, [id], { matchType: "transfer" }),
      explainBankCredits(companyId, [id], { matchType: "tax_or_loan" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(reconciliationMatches)).toHaveLength(1);
  });
});
