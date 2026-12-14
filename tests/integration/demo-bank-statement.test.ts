import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companyMemberships, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: <T,>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
// Drawing hundreds of receipt PDFs is covered by the unit test; keep this one quick.
vi.mock("@/lib/demo/files", async (original) => ({
  ...(await original<typeof import("@/lib/demo/files")>()),
  renderReceiptPdf: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async () => ({ id: "sent" })),
}));
const clerk = vi.hoisted(() => ({ userId: "user_clerk_demo_tester" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: clerk.userId, sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: `${clerk.userId}@example.com`, verification: { status: "verified" } },
    firstName: "Test",
    lastName: "User",
    publicMetadata: {},
  })),
}));

const { createDemoCompany } = await import("@/lib/demo/create");
const { GET } = await import("@/app/api/demo/bank-statement/route");
const { importBankCsv } = await import("@/actions/bank");
const { todayIsoDate } = await import("@/lib/dates");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let demoId: string;
let csv: string;

async function addUser(companyId: string, clerkUserId: string) {
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId, email: `${clerkUserId}@example.com`, name: "Tester", role: "admin" })
    .returning();
  await db.insert(companyMemberships).values({ userId: user!.id, companyId, role: "admin" });
}

async function importCsv(text: string) {
  const fd = new FormData();
  fd.set("csv", new File([text], "statement.csv", { type: "text/csv" }));
  return importBankCsv(fd);
}

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);

  const real = await seedCompany(db, { name: "Real Customer Ltd" });
  await addUser(real!.id, "user_clerk_real_tester");
  const created = await createDemoCompany({
    adminEmail: "demo.founder@example.com",
    accountantEmail: "demo.accountant@example.com",
  });
  demoId = created.companyId;
  await addUser(demoId, "user_clerk_demo_tester");
}, 180_000);

afterAll(async () => {
  setTestDb(null);
  await ctx.client.close();
});

describe("demo sample bank statement", () => {
  it("is not found for a real company", async () => {
    clerk.userId = "user_clerk_real_tester";
    try {
      const res = await GET();
      expect(res.status).toBe(404);
    } finally {
      clerk.userId = "user_clerk_demo_tester";
    }
  });

  it("downloads as a Starling CSV for a demo company", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(`starling-statement-sample-${todayIsoDate()}.csv`);
    csv = await res.text();
    expect(csv.split("\n")[0]).toBe("Date,Counter Party,Reference,Type,Amount (GBP),Balance (GBP)");
    expect((await (await GET()).text())).toBe(csv);
  });

  it("imports new rows, skips the two it already has and suggests the invoice payments", async () => {
    const rows = csv.trim().split("\n").length - 1;
    // 10 rows, or 9 when the demo's bank already has the pending receipt's payment.
    expect(rows).toBeGreaterThanOrEqual(9);
    const result = await importCsv(csv);
    expect(result).toMatchObject({ ok: true, inserted: rows - 2, skipped: 2, usedProvider: "starling" });
    const invoiceRefs = (result.suggestions ?? [])
      .filter((s) => s.matchType === "invoice_payment")
      .map((s) => s.tx.reference);
    expect(invoiceRefs.length).toBeGreaterThanOrEqual(2);
    for (const ref of invoiceRefs) expect(csv).toContain(`,${ref},`);
  });

  it("skips everything on a second import", async () => {
    const rows = csv.trim().split("\n").length - 1;
    expect(await importCsv(csv)).toMatchObject({ ok: true, inserted: 0, skipped: rows });
  });
});
