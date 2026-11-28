import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, gte, lte, notInArray, sum } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, creditNotes, invoices } from "@/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/demo/files", async (original) => ({
  ...(await original<typeof import("@/lib/demo/files")>()),
  renderReceiptPdf: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async () => ({ id: "sent" })),
}));

const { createDemoCompany } = await import("@/lib/demo/create");
const { getVatSummary } = await import("@/lib/reports/queries");
const { getVatReturn } = await import("@/lib/vat-return/queries");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let demoId: string;

/** Calendar quarters covering the demo company's three years of books, and some empty ones. */
function quarters(fromYear: number, toYear: number) {
  const out: Array<{ periodStart: string; periodEnd: string }> = [];
  for (let y = fromYear; y <= toYear; y++) {
    for (const [s, e] of [
      ["01-01", "03-31"],
      ["04-01", "06-30"],
      ["07-01", "09-30"],
      ["10-01", "12-31"],
    ]) {
      out.push({ periodStart: `${y}-${s}`, periodEnd: `${y}-${e}` });
    }
  }
  return out;
}

async function netSales(from: string, to: string) {
  const [inv] = await db
    .select({ net: sum(invoices.netPence).mapWith(Number) })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, demoId),
        notInArray(invoices.status, ["draft", "void"]),
        eq(invoices.broughtForward, false),
        gte(invoices.issueDate, from),
        lte(invoices.issueDate, to),
      ),
    );
  const [cn] = await db
    .select({ net: sum(creditNotes.netPence).mapWith(Number) })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.companyId, demoId),
        eq(creditNotes.status, "issued"),
        gte(creditNotes.issueDate, from),
        lte(creditNotes.issueDate, to),
      ),
    );
  return (inv?.net ?? 0) - (cn?.net ?? 0);
}

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const created = await createDemoCompany({
    adminEmail: "demo.founder@example.com",
    accountantEmail: "demo.accountant@example.com",
  });
  demoId = created.companyId;
}, 180_000);

afterAll(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("the nine-box return on three years of demo books", () => {
  it("matches the VAT summary's output and input VAT every quarter", async () => {
    let quartersWithSales = 0;
    for (const period of quarters(2023, 2027)) {
      const result = await getVatReturn(demoId, period);
      if (!result.ok) throw new Error(result.reason);
      const summary = await getVatSummary(demoId, period.periodStart, period.periodEnd);
      const selfAccounted = result.contributions.reduce((n, c) => n + c.selfAccountedVatPence, 0);

      expect(result.boxes.vatDueSales - selfAccounted, period.periodStart).toBe(summary.vatOnSalesPence);
      expect(result.boxes.vatReclaimedCurrPeriod - selfAccounted, period.periodStart).toBe(summary.vatOnPurchasesPence);
      expect(result.boxes.totalVatDue - result.boxes.vatReclaimedCurrPeriod).toBe(result.netVatPence);
      if (summary.vatOnSalesPence > 0) quartersWithSales++;
    }
    expect(quartersWithSales).toBeGreaterThan(4);
  }, 120_000);

  it("puts every sale's net value in Box 6", async () => {
    for (const period of quarters(2024, 2026)) {
      const result = await getVatReturn(demoId, period);
      if (!result.ok) throw new Error(result.reason);
      expect(result.valuesPence.box6 - result.contributions
        .filter((c) => c.kind === "expense")
        .reduce((n, c) => n + (c.boxes.includes(6) ? c.netPence : 0), 0), period.periodStart).toBe(
        await netSales(period.periodStart, period.periodEnd),
      );
      expect(result.boxes.totalValueSalesExVAT).toBe(Math.trunc(result.valuesPence.box6 / 100));
    }
  }, 120_000);

  it("refuses schemes it doesn't support yet, and companies not registered for VAT", async () => {
    const period = { periodStart: "2026-01-01", periodEnd: "2026-03-31" };
    await db.update(companies).set({ vatAccountingScheme: "flat_rate" }).where(eq(companies.id, demoId));
    expect(await getVatReturn(demoId, period)).toEqual({ ok: false, reason: "unsupported_scheme", scheme: "flat_rate" });
    await db.update(companies).set({ vatAccountingScheme: "standard", vatRegistered: false }).where(eq(companies.id, demoId));
    expect(await getVatReturn(demoId, period)).toEqual({ ok: false, reason: "not_vat_registered" });
    await db.update(companies).set({ vatRegistered: true }).where(eq(companies.id, demoId));
  });
});
