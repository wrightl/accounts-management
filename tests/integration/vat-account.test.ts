import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import {
  auditLog,
  bankAccounts,
  bankTransactions,
  hmrcConnections,
  users,
  vatLiabilities,
  vatPayments,
} from "@/db/schema";
import { resetServerEnvCache } from "@/env";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));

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
const { HmrcApiError } = await import("@/lib/hmrc/client");
const { getStoredVatAccount, syncVatAccount, syncVatFromHmrc } = await import("@/lib/hmrc/vat-account");
const { getSafeToPay } = await import("@/lib/safe-to-pay/queries");
const { getForecastInputs } = await import("@/lib/forecast/queries");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let adminId: string;

/** Six days before last quarter's VAT is due, so Alfa would still estimate it from the books. */
const NOW = new Date("2026-11-01T10:00:00Z");
const TODAY = "2026-11-01";

const BATCH = {
  method: "BATCH_PROCESS_DIRECT" as const,
  userId: null,
  companyId: "",
  osUser: "test",
  deviceId: "beec798b-b366-47fa-b1f8-92cede14a1ce",
  localIps: ["10.0.0.4"],
  localIpsAt: NOW,
  macAddresses: [],
  utcOffsetMinutes: 0,
  osFamily: "Linux",
  osVersion: "6.1.0",
  deviceManufacturer: null,
  deviceModel: null,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const LAST_QUARTER = {
  taxPeriod: { from: "2026-07-01", to: "2026-09-30" },
  type: "VAT Return Debit Charge",
  originalAmount: 1234.56,
  outstandingAmount: 1234.56,
  due: "2026-11-07",
};
const OLD_INTEREST = { type: "VAT Default Interest", originalAmount: 12.3, outstandingAmount: 12.3, due: "2026-09-01" };
const PAID_QUARTER = {
  taxPeriod: { from: "2026-04-01", to: "2026-06-30" },
  type: "VAT Return Debit Charge",
  originalAmount: 800,
  outstandingAmount: 0,
  due: "2026-08-07",
};

/** HMRC's answer for each VAT resource the fake is asked for. */
function hmrc(answers: { liabilities?: unknown; payments?: unknown; obligations?: unknown }) {
  return vi.fn(async (url: URL | string) => {
    const u = String(url);
    for (const key of ["liabilities", "payments", "obligations"] as const) {
      if (u.includes(`/${key}`)) {
        const answer = answers[key];
        return answer instanceof Response ? answer : json(answer ?? { code: "NOT_FOUND", message: "None" }, answer ? 200 : 404);
      }
    }
    throw new Error(`unexpected ${u}`);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

async function connect(company = companyId, user = adminId) {
  const url = new URL(await startHmrcConnect({ companyId: company, userId: user, now: NOW }));
  await completeHmrcConnect({
    companyId: company,
    userId: user,
    state: url.searchParams.get("state")!,
    code: "code-1",
    now: NOW,
    fetchImpl: vi.fn(async () =>
      json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 14400, scope: "read:vat write:vat" }),
    ),
  });
}

function sync(fetchImpl: typeof fetch, company = companyId) {
  return syncVatAccount({ companyId: company, fraud: { ...BATCH, companyId: company }, actorUserId: null, now: NOW, fetchImpl });
}

async function bankDebit(company: string, bookedAt: string, amountPence: number, counterparty = "HMRC VAT") {
  const [account] = await db.insert(bankAccounts).values({ companyId: company, name: "Current", provider: "starling" }).returning();
  const [row] = await db
    .insert(bankTransactions)
    .values({ bankAccountId: account!.id, externalId: `tx-${company}-${bookedAt}-${amountPence}`, bookedAt, amountPence, counterparty })
    .returning();
  return row!;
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
  const company = await seedCompany(db, {
    name: "Owing Ltd",
    vatRegistered: true,
    vatNumber: "GB123456789",
    vatQuarterEndMonth: 3,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  companyId = company!.id;
  const [admin] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_admin", email: "admin@example.com", name: "Ada", role: "admin" })
    .returning();
  adminId = admin!.id;
});

afterEach(async () => {
  vi.useRealTimers();
  setTestDb(null);
  await ctx.client.close();
});

describe("syncing VAT liabilities and payments", () => {
  it("asks HMRC for the last year and stores the amounts in pence", async () => {
    await connect();
    const fetchImpl = hmrc({
      liabilities: { liabilities: [LAST_QUARTER, OLD_INTEREST] },
      payments: { payments: [{ amount: 800, received: "2026-08-06" }, { amount: 5 }] },
    });
    expect(await sync(fetchImpl)).toEqual({ ok: true, liabilities: 2, payments: 2, from: "2025-11-02", to: TODAY });

    const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual([
      "https://test-api.service.hmrc.gov.uk/organisations/vat/123456789/liabilities?from=2025-11-02&to=2026-11-01",
      "https://test-api.service.hmrc.gov.uk/organisations/vat/123456789/payments?from=2025-11-02&to=2026-11-01",
    ]);
    const liabilities = await db.select().from(vatLiabilities).orderBy(vatLiabilities.dueDate);
    expect(liabilities.map((l) => [l.type, l.periodEnd, l.originalAmountPence, l.outstandingAmountPence, l.dueDate])).toEqual([
      ["VAT Default Interest", null, 1230, 1230, "2026-09-01"],
      ["VAT Return Debit Charge", "2026-09-30", 123_456, 123_456, "2026-11-07"],
    ]);
    const payments = await db.select().from(vatPayments).orderBy(vatPayments.amountPence);
    expect(payments.map((p) => [p.amountPence, p.receivedOn])).toEqual([
      [500, null],
      [80_000, "2026-08-06"],
    ]);
    const [connection] = await db.select().from(hmrcConnections);
    expect(connection!.vatAccountSyncedAt?.toISOString()).toBe(NOW.toISOString());
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "hmrc.api"))).toHaveLength(2);
  });

  it("replaces what it stored last time, and treats NOT_FOUND as nothing", async () => {
    await connect();
    await sync(hmrc({ liabilities: { liabilities: [LAST_QUARTER] }, payments: { payments: [{ amount: 1, received: TODAY }] } }));
    await sync(hmrc({}));
    expect(await db.select().from(vatLiabilities)).toEqual([]);
    expect(await db.select().from(vatPayments)).toEqual([]);
    expect(await getStoredVatAccount(companyId)).toMatchObject({ liabilities: [], payments: [] });
  });

  it("keeps what it had when HMRC fails or sends something unreadable", async () => {
    await connect();
    await sync(hmrc({ liabilities: { liabilities: [LAST_QUARTER] } }));
    await expect(sync(hmrc({ liabilities: { liabilities: [{ type: "x" }] } }))).rejects.toBeInstanceOf(HmrcApiError);
    await expect(
      sync(hmrc({ liabilities: { liabilities: [] }, payments: json({ code: "SERVER_ERROR", message: "Down" }, 500) })),
    ).rejects.toBeInstanceOf(HmrcApiError);
    expect(await db.select().from(vatLiabilities)).toHaveLength(1);
  });

  it("needs a VAT number", async () => {
    await connect();
    const { companies } = await import("@/db/schema");
    await db.update(companies).set({ vatNumber: null }).where(eq(companies.id, companyId));
    const fetchImpl = hmrc({});
    expect(await sync(fetchImpl)).toEqual({ ok: false, reason: "no_vat_number" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("checks the periods first, then what's owed and paid", async () => {
    await connect();
    const fetchImpl = hmrc({
      obligations: { obligations: [] },
      liabilities: { liabilities: [LAST_QUARTER] },
    });
    await syncVatFromHmrc({ companyId, fraud: { ...BATCH, companyId }, actorUserId: null, now: NOW, fetchImpl });
    expect(fetchImpl.mock.calls.map((c) => new URL(String(c[0])).pathname.split("/").at(-1))).toEqual([
      "obligations",
      "liabilities",
      "payments",
    ]);
  });
});

describe("the stored VAT account", () => {
  it("is null until a sync has run over the current connection", async () => {
    expect(await getStoredVatAccount(companyId)).toBeNull();
    await connect();
    expect(await getStoredVatAccount(companyId)).toBeNull();
    await sync(hmrc({}));
    expect(await getStoredVatAccount(companyId)).not.toBeNull();
  });

  it("pairs each payment with the company's own bank debit", async () => {
    const other = await seedCompany(db, { name: "Other Ltd", vatRegistered: true, vatNumber: "GB987654321" });
    // Another company's identical debit, a day closer, must not be used.
    await bankDebit(other.id, "2026-08-06", -80_000);
    const own = await bankDebit(companyId, "2026-08-04", -80_000);
    await connect();
    await sync(hmrc({ payments: { payments: [{ amount: 800, received: "2026-08-06" }, { amount: 300, received: "2026-05-07" }] } }));

    const account = await getStoredVatAccount(companyId);
    const byAmount = new Map(account!.payments.map((p) => [p.amountPence, p.bankTransaction]));
    expect(byAmount.get(80_000)).toMatchObject({ id: own.id, bookedAt: "2026-08-04", description: "HMRC VAT" });
    expect(byAmount.get(30_000)).toBeNull();
  });

  it("never shows another company's liabilities", async () => {
    const other = await seedCompany(db, { name: "Other Ltd", vatRegistered: true, vatNumber: "GB987654321" });
    const [otherAdmin] = await db
      .insert(users)
      .values({ companyId: other.id, clerkUserId: "user_other", email: "o@example.com", role: "admin" })
      .returning();
    await connect(other.id, otherAdmin!.id);
    await sync(hmrc({ liabilities: { liabilities: [LAST_QUARTER] } }), other.id);
    await connect();
    await sync(hmrc({}));
    expect((await getStoredVatAccount(companyId))!.liabilities).toEqual([]);
    expect((await getStoredVatAccount(other.id))!.liabilities).toHaveLength(1);
  });
});

describe("Safe to pay and the forecast", () => {
  it("estimate last quarter from the books until Alfa has checked with HMRC", async () => {
    const safe = await getSafeToPay(companyId, TODAY);
    expect(safe.vatParts.map((p) => p.label)).toEqual([
      "This quarter to date (ends 31/12/2026)",
      "Last quarter, due 07/11/2026",
    ]);
    expect(safe.vatCheckedWithHmrcAt).toBeNull();
  });

  it("use what HMRC says is owed in place of the estimate, including older charges", async () => {
    await connect();
    await sync(hmrc({ liabilities: { liabilities: [LAST_QUARTER, OLD_INTEREST, PAID_QUARTER] } }));

    const safe = await getSafeToPay(companyId, TODAY);
    expect(safe.vatParts).toEqual([
      { label: "This quarter to date (ends 31/12/2026)", pence: 0 },
      { label: "VAT Default Interest, owed to HMRC, overdue since 01/09/2026", pence: 1230, source: "hmrc" },
      {
        label: "VAT return for 01/07/2026 to 30/09/2026, owed to HMRC, due 07/11/2026",
        pence: 123_456,
        source: "hmrc",
      },
    ]);
    expect(safe.result.vatOwedPence).toBe(124_686);
    expect(safe.vatCheckedWithHmrcAt?.toISOString()).toBe(NOW.toISOString());

    const forecast = await getForecastInputs(companyId, TODAY);
    const vat = forecast.events.filter((e) => e.kind === "vat");
    expect(vat.map((e) => [e.date, e.amountPence])).toEqual([
      ["2026-09-01", -1230],
      ["2026-11-07", -123_456],
    ]);
  });
});
