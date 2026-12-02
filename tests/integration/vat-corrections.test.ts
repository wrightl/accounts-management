import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { expenses, hmrcConnections, users, vatFiledReturns, vatObligations, vatReturnCorrections } from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn(async () => {}) }));

const ENV = {
  HMRC_CLIENT_ID: "client-id",
  HMRC_CLIENT_SECRET: "client-secret",
  HMRC_ENV: "sandbox",
  HMRC_CONNECT_ENABLED: "true",
  SECRET_BOX_KEY: Buffer.alloc(32, 7).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://alfa.example",
};
const saved: Record<string, string | undefined> = {};

const { completeHmrcConnect, startHmrcConnect } = await import("@/lib/hmrc/connections");
const { syncFiledVatReturns } = await import("@/lib/hmrc/vat-filed-returns");
const { addCorrections, getFiledFigures, getVatReturnForFiling, listFiledPeriodErrors, removeCorrections } = await import(
  "@/lib/vat-return/filing"
);
const { findVatReturnPeriod } = await import("@/lib/vat-return/periods");
const { submitVatReturn } = await import("@/lib/vat-return/submit");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

const NOW = new Date("2026-10-20T10:00:00Z");
const Q3 = "2026-07-01_2026-09-30";

const BATCH = {
  method: "BATCH_PROCESS_DIRECT" as const,
  userId: null,
  companyId: "",
  osUser: "test",
  deviceId: "beec798b-b366-47fa-b1f8-92cede14a1ce",
  localIps: [],
  localIpsAt: NOW,
  macAddresses: [],
  utcOffsetMinutes: 0,
  osFamily: "Linux",
  osVersion: "6.1.0",
  deviceManufacturer: null,
  deviceModel: null,
};
const FRAUD = {
  method: "WEB_APP_VIA_SERVER" as const,
  userId: "u",
  deviceId: null,
  web: null,
  publicIp: null,
  publicPort: null,
  publicIpAt: NOW,
  multiFactor: [],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** HMRC's copy of the Q2 return: £200 reclaimed on £1,000 of purchases. */
const Q2_AT_HMRC = {
  periodKey: "26A2",
  vatDueSales: 0,
  vatDueAcquisitions: 0,
  totalVatDue: 0,
  vatReclaimedCurrPeriod: 200,
  netVatDue: 200,
  totalValueSalesExVAT: 0,
  totalValuePurchasesExVAT: 1000,
  totalValueGoodsSuppliedExVAT: 0,
  totalAcquisitionsExVAT: 0,
};

async function expense(spentAt: string, vatPence: number, description = "Purchase") {
  await db.insert(expenses).values({
    companyId,
    description,
    spentAt,
    amountPence: vatPence * 6,
    vatPence,
    vatRate: 20,
    taxCode: "standard",
    status: "recorded",
  });
}

function syncFiled(fetchImpl: typeof fetch) {
  return syncFiledVatReturns({ companyId, fraud: { ...BATCH, companyId }, actorUserId: null, now: NOW, fetchImpl });
}

async function period(slug: string) {
  const p = await findVatReturnPeriod(companyId, slug, "2026-10-20");
  if (!p) throw new Error(`no period ${slug}`);
  return p;
}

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
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, { name: "Fixing Ltd", vatRegistered: true, vatNumber: "GB123456789" });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;
  const url = new URL(await startHmrcConnect({ companyId, userId: adminId, now: NOW }));
  await completeHmrcConnect({
    companyId,
    userId: adminId,
    state: url.searchParams.get("state")!,
    code: "code-1",
    now: NOW,
    fetchImpl: vi.fn(async () =>
      json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 14400, scope: "read:vat write:vat" }),
    ),
  });
  await db.update(hmrcConnections).set({ vatObligationsSyncedAt: NOW });
  await db.insert(vatObligations).values([
    {
      companyId,
      environment: "sandbox",
      periodKey: "26A2",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      dueDate: "2026-08-07",
      status: "fulfilled",
      receivedOn: "2026-08-01",
      syncedAt: NOW,
    },
    {
      companyId,
      environment: "sandbox",
      periodKey: "26A3",
      periodStart: "2026-07-01",
      periodEnd: "2026-09-30",
      dueDate: "2026-11-07",
      status: "open",
      syncedAt: NOW,
    },
  ]);
  await expense("2026-05-10", 20_000, "Laptop");
  await expense("2026-08-10", 10_000, "Desk");
});

afterEach(async () => {
  vi.useRealTimers();
  setTestDb(null);
  await ctx.client.close();
});

describe("reading filed returns back from HMRC", () => {
  it("fetches each filed return once and stores it in Alfa's units", async () => {
    const fetchImpl = vi.fn(async () => json(Q2_AT_HMRC));
    expect(await syncFiled(fetchImpl as unknown as typeof fetch)).toEqual({ fetched: 1, failed: 0 });
    expect(String((fetchImpl.mock.calls[0] as unknown as [URL])[0])).toBe(
      "https://test-api.service.hmrc.gov.uk/organisations/vat/123456789/returns/26A2",
    );
    const figures = await getFiledFigures(companyId, "26A2");
    expect(figures.hmrc).toMatchObject({ vatReclaimedCurrPeriod: 20_000, netVatDue: 20_000, totalValuePurchasesExVAT: 1000 });
    expect(figures.filed).toEqual(figures.hmrc);
    expect(figures.sent).toBeNull();

    const again = vi.fn();
    expect(await syncFiled(again as unknown as typeof fetch)).toEqual({ fetched: 0, failed: 0 });
    expect(again).not.toHaveBeenCalled();
  });

  it("remembers when HMRC has no copy, and tries again after any other failure", async () => {
    expect(await syncFiled(vi.fn(async () => json({ code: "SERVER_ERROR", message: "Down" }, 500)) as unknown as typeof fetch)).toEqual({
      fetched: 0,
      failed: 1,
    });
    expect(await db.select().from(vatFiledReturns)).toEqual([]);
    expect(await syncFiled(vi.fn(async () => json({ code: "NOT_FOUND", message: "None" }, 404)) as unknown as typeof fetch)).toEqual({
      fetched: 1,
      failed: 0,
    });
    expect(await getFiledFigures(companyId, "26A2")).toEqual({ hmrc: null, sent: null, filed: null });
    const { unchecked } = await listFiledPeriodErrors(companyId);
    expect(unchecked.map((p) => p.periodKey)).toEqual(["26A2"]);
  });
});

describe("errors on filed returns", () => {
  it("are what the books now say less what HMRC holds", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    expect((await listFiledPeriodErrors(companyId)).errors).toEqual([]);

    // A Q2 receipt turns up after the return was filed: £50 more to reclaim.
    await expense("2026-06-20", 5_000, "Late receipt");
    const { errors } = await listFiledPeriodErrors(companyId, await period(Q3));
    expect(errors).toEqual([
      expect.objectContaining({ periodKey: "26A2", filedNetPence: -20_000, currentNetPence: -25_000, errorPence: -5_000 }),
    ]);
  });

  it("can be corrected on the next return, then taken out again", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 5_000, "Late receipt");
    const q3 = await period(Q3);

    expect(await addCorrections(companyId, adminId, q3)).toEqual({ ok: true, count: 1 });
    const corrected = await getVatReturnForFiling(companyId, q3);
    if (!corrected.ok) throw new Error("not ok");
    // £100 on the Desk plus the £50 Q2 correction, in Box 4.
    expect(corrected.boxes).toMatchObject({ vatReclaimedCurrPeriod: 15_000, netVatDue: 15_000 });
    expect(corrected.uncorrectedBoxes.vatReclaimedCurrPeriod).toBe(10_000);
    expect(corrected.correctionPence).toBe(-5_000);
    // Nothing left to correct, and adding again does nothing new.
    expect((await listFiledPeriodErrors(companyId, q3)).errors).toEqual([]);
    expect(await addCorrections(companyId, adminId, q3)).toMatchObject({ ok: false });

    expect(await removeCorrections(companyId, q3)).toEqual({ ok: true, count: 1 });
    expect((await listFiledPeriodErrors(companyId, q3)).errors).toHaveLength(1);
  });

  it("are counted once when two requests add them at the same time", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 5_000, "Late receipt");
    const q3 = await period(Q3);
    const results = await Promise.all([addCorrections(companyId, adminId, q3), addCorrections(companyId, adminId, q3)]);
    expect(results.some((r) => r.ok)).toBe(true);
    const rows = await db.select().from(vatReturnCorrections);
    expect(rows.map((r) => r.netErrorPence)).toEqual([-5_000]);
    const corrected = await getVatReturnForFiling(companyId, q3);
    expect(corrected.ok && corrected.correctionPence).toBe(-5_000);
  });

  it("add a later change to the same return's correction, rather than a second one", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 5_000, "Late receipt");
    const q3 = await period(Q3);
    await addCorrections(companyId, adminId, q3);
    await expense("2026-06-21", 1_000, "Another late receipt");
    expect(await addCorrections(companyId, adminId, q3)).toEqual({ ok: true, count: 1 });
    const rows = await db.select().from(vatReturnCorrections);
    expect(rows.map((r) => r.netErrorPence)).toEqual([-6_000]);
  });

  it("can't go on a return when they are over HMRC's limit", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 1_100_000, "Big missed receipt");
    expect(await addCorrections(companyId, adminId, await period(Q3))).toEqual({
      ok: false,
      error: expect.stringContaining("VAT652"),
    });
    expect(await db.select().from(vatReturnCorrections)).toEqual([]);
  });

  it("only go on a return whose period has ended", async () => {
    await db.update(vatObligations).set({ periodEnd: "2026-10-31" });
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 5_000);
    const current = await findVatReturnPeriod(companyId, "2026-07-01_2026-10-31", "2026-10-20");
    expect(await addCorrections(companyId, adminId, current!)).toMatchObject({
      ok: false,
      error: "Corrections go on a return once its period has ended.",
    });
  });

  it("go to HMRC in the corrected boxes, and stay once the return is filed", async () => {
    await syncFiled(vi.fn(async () => json(Q2_AT_HMRC)) as unknown as typeof fetch);
    await expense("2026-06-20", 5_000, "Late receipt");
    const q3 = await period(Q3);
    await addCorrections(companyId, adminId, q3);
    const expected = await getVatReturnForFiling(companyId, q3);
    if (!expected.ok) throw new Error("not ok");

    const fetchImpl = vi.fn(async () =>
      json({ processingDate: "2026-10-20T10:00:05.000Z", formBundleNumber: "123456789012", paymentIndicator: "BANK" }, 201),
    );
    const result = await submitVatReturn({
      companyId,
      userId: adminId,
      slug: Q3,
      declared: true,
      expectedBoxes: expected.boxes,
      fraud: FRAUD,
      now: NOW,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ ok: true });
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [URL, RequestInit])[1].body));
    expect(body).toMatchObject({ periodKey: "26A3", vatReclaimedCurrPeriod: 150, netVatDue: 150 });

    const [row] = await db.select().from(vatReturnCorrections);
    expect(row!.filedAt?.toISOString()).toBe(NOW.toISOString());
    expect(await removeCorrections(companyId, await period(Q3))).toMatchObject({ ok: false });
    // Q3 as sent carries the correction, and so do the books, so neither return shows an error now.
    expect((await listFiledPeriodErrors(companyId)).errors).toEqual([]);
  });

  it("never picks up another company's corrections", async () => {
    const other = await seedCompany(db, { name: "Other Ltd", vatRegistered: true, vatNumber: "GB987654321" });
    await db.insert(vatReturnCorrections).values({
      companyId: other.id,
      environment: "sandbox",
      sourcePeriodKey: "26A2",
      sourcePeriodStart: "2026-04-01",
      sourcePeriodEnd: "2026-06-30",
      periodKey: "26A3",
      netErrorPence: 99_999,
    });
    const r = await getVatReturnForFiling(companyId, await period(Q3));
    expect(r.ok && r.corrections).toEqual([]);
  });
});
