import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { bankAccounts, bankTransactions, companies, reconciliationMatches } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { amount, findSheet, formula, labelledRow, LTD_YEAR, seedYearEnd, TAX_YEAR } from "./year-end-fixture";

vi.mock("server-only", () => ({}));

const { countRefundsToSort, listRefundsToSort, sortRefunds } = await import("@/lib/bank/refunds-to-sort");
const { listBankTransactions } = await import("@/lib/bank/queries");
const { getProfitAndLoss } = await import("@/lib/reports/queries");
const { getItsaPeriodSummary } = await import("@/lib/income-tax/period-summary");
const { prepareYearEndPack } = await import("@/lib/year-end/pack");
const { getTodayCandidates } = await import("@/lib/today/queries");
const { TAB } = await import("@/lib/year-end/workbook");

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

async function companyWithAccount() {
  const company = await seedCompany(db, { slug: `co-${Math.random().toString(36).slice(2)}` });
  const [account] = await db
    .insert(bankAccounts)
    .values({ companyId: company.id, name: "Current account", provider: "starling" })
    .returning();
  return { companyId: company.id, accountId: account.id };
}

async function refund(
  accountId: string,
  amountPence: number,
  refundCategory: string | null,
  bookedAt = "2026-03-15",
) {
  const [tx] = await db
    .insert(bankTransactions)
    .values({
      bankAccountId: accountId,
      externalId: `refund-${Math.random()}`,
      bookedAt,
      amountPence,
      counterparty: "East Midlands Railway",
    })
    .returning();
  await db.insert(reconciliationMatches).values({
    bankTransactionId: tx.id,
    matchType: "other_income",
    incomeCategory: "Refund",
    refundCategory,
    confirmed: true,
  });
  return tx;
}

async function refundCategoryOf(bankTransactionId: string) {
  const [row] = await db
    .select({ refundCategory: reconciliationMatches.refundCategory })
    .from(reconciliationMatches)
    .where(eq(reconciliationMatches.bankTransactionId, bankTransactionId));
  return row?.refundCategory ?? null;
}

describe("a refund that names its cost", () => {
  it("reduces expenses in the profit and loss instead of counting as income", async () => {
    const { companyId, accountId } = await companyWithAccount();
    await refund(accountId, 1_850, "Travel");
    await refund(accountId, 500, null);

    const pnl = await getProfitAndLoss(companyId, "2026-01-01", "2026-12-31");
    // The unsorted refund is still income until someone sorts it.
    expect(pnl.otherIncomePence).toBe(500);
    expect(pnl.refundsPence).toBe(1_850);
    expect(pnl.expensePence).toBe(-1_850);
    expect(pnl.profitPence).toBe(500 + 1_850);
  });

  it("shows as less a cost on the year-end profit and loss, with every figure tying to its tab", async () => {
    const { companyId, account } = await seedYearEnd(db, { entityType: "limited_company", period: LTD_YEAR });
    await refund(account.id, 1_000, "Travel", LTD_YEAR.from);

    const pack = await prepareYearEndPack({ companyId, period: LTD_YEAR, includeVat: true });
    const pnl = findSheet(pack.workbook.sheets, TAB.pnl);
    expect(amount(pnl, "Travel")).toBe(6_000);
    expect(amount(pnl, "Less: refunds of Travel")).toBe(-1_000);
    expect(amount(pnl, "Total expenses")).toBe(7_500);
    expect(amount(pnl, "Total income")).toBe(60_000);
    expect(formula(labelledRow(pnl, "Less: refunds of Travel")[1])).toContain("'Other income'!");
    expect(pack.figures.pnl.refunds).toEqual([{ category: "Travel", pence: 1_000 }]);
    expect(pack.checks.find((c) => c.key === "summary-ties")?.items ?? []).toEqual([]);
  });

  it("comes off the cost's HMRC line in the quarterly update", async () => {
    const { companyId, account } = await seedYearEnd(db, {
      entityType: "sole_trader",
      period: TAX_YEAR,
      accountingBasis: "accruals",
    });
    await refund(account.id, 1_000, "Travel", TAX_YEAR.from);

    const result = await getItsaPeriodSummary(companyId, { periodStart: TAX_YEAR.from, periodEnd: TAX_YEAR.to });
    if (!result.ok) throw new Error("no summary");
    const line = result.summary.lines.find((l) => l.line === "carVanTravelExpenses")!;
    expect(line.expensePence).toBe(5_000);
    // Neither the refund nor the interest is business income.
    expect(result.summary.otherIncomePence).toBe(0);
    expect(result.summary.contributions.find((c) => c.kind === "refund")).toMatchObject({
      section: "carVanTravelExpenses",
      pence: -1_000,
      category: "Travel",
    });
  });
});

describe("refunds to sort", () => {
  it("lists, counts and filters only this company's refunds with no cost named", async () => {
    const { companyId, accountId } = await companyWithAccount();
    const other = await companyWithAccount();
    const unsorted = await refund(accountId, 1_850, null);
    await refund(accountId, 900, "Office");
    await refund(other.accountId, 700, null);

    expect((await listRefundsToSort(companyId)).map((r) => r.bankTransactionId)).toEqual([unsorted.id]);
    expect(await countRefundsToSort(companyId)).toBe(1);
    expect(await countRefundsToSort(companyId, { from: "2026-04-01", to: "2026-06-30" })).toBe(0);
    const { rows } = await listBankTransactions(companyId, { reconciliation: "refund_to_sort" });
    expect(rows.map((r) => r.id)).toEqual([unsorted.id]);
  });

  it("saves the cost once, and keeps the first choice when two people sort the same refund", async () => {
    const { companyId, accountId } = await companyWithAccount();
    const tx = await refund(accountId, 1_850, null);

    const first = await sortRefunds(companyId, [{ bankTransactionId: tx.id, refundCategory: "travel" }]);
    expect(first).toEqual({ ok: true, saved: 1, skipped: 0 });
    const second = await sortRefunds(companyId, [{ bankTransactionId: tx.id, refundCategory: "Office" }]);
    expect(second).toEqual({ ok: true, saved: 0, skipped: 1 });
    expect(await refundCategoryOf(tx.id)).toBe("Travel");
    expect(await countRefundsToSort(companyId)).toBe(0);
  });

  it("won't sort another company's refund, one in the locked period, or with a cost that can't be refunded", async () => {
    const { companyId, accountId } = await companyWithAccount();
    const other = await companyWithAccount();
    const theirs = await refund(other.accountId, 700, null);
    const locked = await refund(accountId, 400, null, "2025-12-31");
    await db.update(companies).set({ booksLockedThrough: "2025-12-31" }).where(eq(companies.id, companyId));

    expect(await sortRefunds(companyId, [{ bankTransactionId: theirs.id, refundCategory: "Travel" }])).toEqual({
      ok: true,
      saved: 0,
      skipped: 1,
    });
    expect(await sortRefunds(companyId, [{ bankTransactionId: locked.id, refundCategory: "Travel" }])).toEqual({
      ok: true,
      saved: 0,
      skipped: 1,
    });
    expect((await sortRefunds(companyId, [{ bankTransactionId: locked.id, refundCategory: "Mileage" }])).ok).toBe(
      false,
    );
    expect(await refundCategoryOf(theirs.id)).toBeNull();
    expect(await refundCategoryOf(locked.id)).toBeNull();
    expect((await listRefundsToSort(companyId))[0]?.locked).toBe(true);
  });

  it("only reminds people about refunds they can sort, not ones in the locked period", async () => {
    const { companyId, accountId } = await companyWithAccount();
    await refund(accountId, 400, null, "2025-12-31");
    await db.update(companies).set({ booksLockedThrough: "2025-12-31" }).where(eq(companies.id, companyId));
    const reminder = async () =>
      (await getTodayCandidates(companyId, () => true, "2026-03-20")).find((c) => c.kind === "refunds");

    expect(await countRefundsToSort(companyId)).toBe(0);
    expect(await reminder()).toBeUndefined();

    await refund(accountId, 1_850, null, "2026-01-01");
    expect((await reminder())?.count).toBe(1);
  });

  it("tells the year-end pack's reader that a locked refund needs the lock date moved", async () => {
    const { companyId, account } = await seedYearEnd(db, { entityType: "limited_company", period: LTD_YEAR });
    await refund(account.id, 400, null, LTD_YEAR.from);
    await refund(account.id, 700, null, LTD_YEAR.to);
    await db.update(companies).set({ booksLockedThrough: LTD_YEAR.from }).where(eq(companies.id, companyId));

    const pack = await prepareYearEndPack({ companyId, period: LTD_YEAR, includeVat: true });
    const items = pack.checks.find((c) => c.key === "refunds-to-sort")!.items;
    expect(items.map((i) => [i.pence, i.text.includes("locked period")])).toEqual([
      [400, true],
      [700, false],
    ]);
  });
});
