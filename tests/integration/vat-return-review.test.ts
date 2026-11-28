import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, deadlineFilings, expenses, hmrcConnections, users, vatObligations, vatReturnPreparations } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const session = vi.hoisted(() => ({ companyId: "", localUserId: "" }));
// Permissions and the company checks are covered in the mutate tests; act as the preparer.
vi.mock("@/lib/mutate", () => ({
  mutate: vi.fn(
    async (
      _perm: string,
      fn: (ctx: { companyId: string; localUserId: string }) => Promise<{ ok: boolean }>,
      after?: { audit?: { action: string; entityType: string; meta?: Record<string, unknown> } },
    ) => {
      const result = await fn({ companyId: session.companyId, localUserId: session.localUserId });
      if (result.ok && after?.audit) {
        const { getDb } = await import("@/db");
        await getDb().insert(auditLog).values({
          companyId: session.companyId,
          actorUserId: session.localUserId,
          action: after.audit.action,
          entityType: after.audit.entityType,
          meta: after.audit.meta,
        });
      }
      return result;
    },
  ),
}));

const ENV = {
  HMRC_CLIENT_ID: "client-id",
  HMRC_CLIENT_SECRET: "client-secret",
  HMRC_ENV: "sandbox",
  HMRC_CONNECT_ENABLED: "true",
  SECRET_BOX_KEY: Buffer.alloc(32, 7).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { listVatReturnPeriods, findVatReturnPeriod, getVatReturnPreparation, listPreparedPeriodSlugs } = await import(
  "@/lib/vat-return/periods"
);
const { prepareVatReturn, clearVatReturnPreparation } = await import("@/actions/vat-returns");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let accountantId: string;

const TODAY = "2026-12-01";

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  resetServerEnvCache();
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetServerEnvCache();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, { name: "Filing Ltd", vatRegistered: true, vatNumber: "GB123456789", vatQuarterEndMonth: 3 });
  companyId = company!.id;
  const [accountant] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_acc", email: "acc@example.com", name: "Ann Accountant", role: "accountant" })
    .returning();
  accountantId = accountant!.id;
  session.companyId = companyId;
  session.localUserId = accountantId;
});

afterEach(async () => {
  vi.useRealTimers();
  setTestDb(null);
  await ctx.client.close();
});

async function addExpense(spentAt: string, amountPence: number, vatPence: number, needsReview = false) {
  await db.insert(expenses).values({
    companyId,
    description: `Spend ${spentAt}`,
    spentAt,
    amountPence,
    vatPence,
    vatRate: vatPence ? 20 : 0,
    taxCode: vatPence ? "standard" : "zero_rated",
    taxCodeNeedsReview: needsReview,
    status: "recorded",
  });
}

describe("VAT return periods", () => {
  it("works out quarters until the company is connected to HMRC", async () => {
    await db.insert(deadlineFilings).values({ companyId, kind: "vat_return", dueDate: "2026-11-07", filedOn: "2026-11-01" });
    const { periods, source } = await listVatReturnPeriods(companyId, TODAY);
    expect(source).toBe("calculated");
    expect(periods.map((p) => [p.slug, p.status, p.dueDate, p.periodKey])).toEqual([
      ["2026-10-01_2026-12-31", "in_progress", "2027-02-07", null],
      ["2026-07-01_2026-09-30", "filed", "2026-11-07", null],
      ["2026-04-01_2026-06-30", "open", "2026-08-07", null],
      ["2026-01-01_2026-03-31", "open", "2026-05-07", null],
      ["2025-10-01_2025-12-31", "open", "2026-02-07", null],
    ]);
  });

  it("uses HMRC's periods once synced", async () => {
    await db.insert(hmrcConnections).values({
      companyId,
      environment: "sandbox",
      scopes: "read:vat write:vat",
      accessTokenSealed: "sealed",
      refreshTokenSealed: "sealed",
      accessTokenExpiresAt: new Date(),
      grantExpiresAt: new Date("2028-06-01T00:00:00Z"),
      vatObligationsSyncedAt: new Date(),
    });
    await db.insert(vatObligations).values([
      { companyId, environment: "sandbox", periodKey: "26A3", periodStart: "2026-07-01", periodEnd: "2026-09-30", dueDate: "2026-11-07", status: "fulfilled", receivedOn: "2026-11-02", syncedAt: new Date() },
      { companyId, environment: "sandbox", periodKey: "26A4", periodStart: "2026-10-01", periodEnd: "2026-12-31", dueDate: "2027-02-07", status: "open", syncedAt: new Date() },
    ]);
    const { periods, source } = await listVatReturnPeriods(companyId, TODAY);
    expect(source).toBe("hmrc");
    expect(periods.map((p) => [p.periodKey, p.status, p.filedOn])).toEqual([
      ["26A4", "in_progress", null],
      ["26A3", "filed", "2026-11-02"],
    ]);
    expect(await findVatReturnPeriod(companyId, "2026-04-01_2026-06-30", TODAY)).toBeNull();
    expect(await findVatReturnPeriod(companyId, "nonsense", TODAY)).toBeNull();
  });
});

describe("preparing a return", () => {
  const SLUG = "2026-04-01_2026-06-30";

  it("keeps the boxes as they were, and spots a change since", async () => {
    await addExpense("2026-05-10", 12000, 2000);
    expect(await prepareVatReturn(SLUG, "  Checked against the bank statement.  ")).toEqual({ ok: true });

    const prepared = await getVatReturnPreparation(companyId, { periodStart: "2026-04-01", periodEnd: "2026-06-30" });
    expect(prepared).toMatchObject({ preparedBy: "Ann Accountant", note: "Checked against the bank statement." });
    expect(prepared!.boxes).toMatchObject({ vatReclaimedCurrPeriod: 2000, totalValuePurchasesExVAT: 100 });
    expect(await listPreparedPeriodSlugs(companyId)).toEqual(new Set([SLUG]));
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "vat_return.prepared"));
    expect(audit).toMatchObject({ actorUserId: accountantId, meta: { period: SLUG } });

    // Preparing again replaces the snapshot rather than adding one.
    await addExpense("2026-06-01", 6000, 1000);
    expect(await prepareVatReturn(SLUG, "")).toEqual({ ok: true });
    const rows = await db.select().from(vatReturnPreparations);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.boxes).toMatchObject({ vatReclaimedCurrPeriod: 3000 });
    expect(rows[0]!.note).toBeNull();
  });

  it("won't prepare a return with tax codes still to check", async () => {
    await addExpense("2026-05-10", 5000, 0, true);
    expect(await prepareVatReturn(SLUG, "")).toEqual({
      ok: false,
      error: "1 document has a tax code to check before the return can be prepared.",
    });
    expect(await db.select().from(vatReturnPreparations)).toEqual([]);
  });

  it("won't prepare a period that hasn't ended, one already filed, or one that doesn't exist", async () => {
    expect(await prepareVatReturn("2026-10-01_2026-12-31", "")).toMatchObject({ ok: false, error: expect.stringContaining("hasn't ended") });
    await db.insert(deadlineFilings).values({ companyId, kind: "vat_return", dueDate: "2026-08-07", filedOn: "2026-08-01" });
    expect(await prepareVatReturn(SLUG, "")).toEqual({ ok: false, error: "This return has already been filed." });
    expect(await prepareVatReturn("2020-01-01_2020-03-31", "")).toEqual({ ok: false, error: "That VAT period wasn't found." });
  });

  it("can be taken back, once", async () => {
    await prepareVatReturn(SLUG, "");
    expect(await clearVatReturnPreparation(SLUG)).toEqual({ ok: true });
    expect(await db.select().from(vatReturnPreparations)).toEqual([]);
    // Nothing left to take back: refused, and nothing more in the audit log.
    expect(await clearVatReturnPreparation(SLUG)).toEqual({ ok: false, error: "This return isn't marked as prepared." });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "vat_return.unprepared"))).toHaveLength(1);
  });

  it("won't take back a filed return", async () => {
    await prepareVatReturn(SLUG, "");
    await db.insert(deadlineFilings).values({ companyId, kind: "vat_return", dueDate: "2026-08-07", filedOn: "2026-08-01" });
    expect(await clearVatReturnPreparation(SLUG)).toEqual({ ok: false, error: "This return has already been filed." });
    expect(await db.select().from(vatReturnPreparations)).toHaveLength(1);
  });

  it("never lists or clears another company's prepared return", async () => {
    await prepareVatReturn(SLUG, "");
    const other = await seedCompany(db, { name: "Other Ltd", vatRegistered: true, vatQuarterEndMonth: 3 });
    expect(await listPreparedPeriodSlugs(other!.id)).toEqual(new Set());
    expect(await getVatReturnPreparation(other!.id, { periodStart: "2026-04-01", periodEnd: "2026-06-30" })).toBeNull();
    session.companyId = other!.id;
    expect(await clearVatReturnPreparation(SLUG)).toEqual({ ok: false, error: "This return isn't marked as prepared." });
    expect(await db.select().from(vatReturnPreparations)).toHaveLength(1);
  });
});
