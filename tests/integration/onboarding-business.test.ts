import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { completeOnboarding } from "@/actions/onboarding";
import { updateCompany, uploadLogo } from "@/actions/settings";
import { getDataOnboarding } from "@/lib/data-onboarding/queries";
import { vatThresholdNote } from "@/lib/onboarding/business";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
// Like the real one, redirect ends the action: a finished trial signup goes on.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "alfa_signup_plan" ? { name, value: '{"plan":"trial"}' } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_business", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@business.example" },
    firstName: "Owner",
    lastName: "Business",
    publicMetadata: {},
  })),
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;

beforeEach(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  await db.insert(users).values({
    clerkUserId: "user_clerk_business",
    email: "owner@business.example",
    name: "Owner",
    role: "pending",
    termsAcceptedVersion: LEGAL_TERMS_VERSION,
    termsAcceptedAt: new Date(),
  });
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const soleTrader = {
  entityType: "sole_trader",
  userName: "Owner Business",
  name: "Owner Plumbing",
  legalName: "Owner Business",
  vatRegistered: "no",
};

const limited = {
  entityType: "limited_company",
  userName: "Owner Business",
  name: "Owner Design",
  legalName: "Owner Design Ltd",
  companyNumber: "12345678",
  financialYearEndMonth: "12",
  addressLines: "1 High Street\nLeeds",
};

async function theCompany() {
  const [row] = await db.select().from(companies).limit(1);
  return row;
}

describe("onboarding's business questions", () => {
  it("keeps the everyday answers and sets VAT up from them", async () => {
    await expect(
      completeOnboarding(
        form({
          ...limited,
          businessDoes: "Web design",
          clientKind: "businesses",
          paidBy: "bank_transfer",
          yearlyIncome: "over_90k",
          vatRegistered: "yes",
          vatNumber: "gb 123 4567 82",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    const company = await theCompany();
    expect(company).toMatchObject({
      vatRegistered: true,
      vatNumber: "GB123456782",
      financialYearEndMonth: 12,
      addressLines: "1 High Street\nLeeds",
      businessProfile: {
        does: "Web design",
        clients: "businesses",
        paidBy: "bank_transfer",
        yearlyIncome: "over_90k",
      },
    });
  });

  it("leaves the optional answers blank when skipped", async () => {
    await expect(completeOnboarding(form(soleTrader))).rejects.toThrow("NEXT_REDIRECT");
    expect(await theCompany()).toMatchObject({
      vatRegistered: false,
      vatNumber: null,
      businessProfile: { does: null, clients: null, paidBy: null, yearlyIncome: null },
    });
  });

  it("needs the VAT question answered, and a valid VAT number when registered", async () => {
    const { vatRegistered: _, ...unanswered } = soleTrader;
    expect(await completeOnboarding(form(unanswered))).toMatchObject({
      ok: false,
      fieldErrors: { vatRegistered: expect.any(String) },
    });
    expect(await completeOnboarding(form({ ...soleTrader, vatRegistered: "yes" }))).toMatchObject({
      ok: false,
      fieldErrors: { vatNumber: expect.any(String) },
    });
    expect(
      await completeOnboarding(form({ ...soleTrader, vatRegistered: "yes", vatNumber: "GB12" })),
    ).toMatchObject({ ok: false, fieldErrors: { vatNumber: expect.any(String) } });
    expect(await db.select().from(companies)).toHaveLength(0);
  });

  it("refuses an answer that isn't one of the choices", async () => {
    expect(await completeOnboarding(form({ ...soleTrader, yearlyIncome: "lots" }))).toMatchObject({
      ok: false,
      fieldErrors: { yearlyIncome: expect.any(String) },
    });
  });

  it("gives a sole trader the tax year without asking, whatever the form says", async () => {
    await expect(
      completeOnboarding(form({ ...soleTrader, financialYearEndMonth: "9" })),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(await theCompany()).toMatchObject({ financialYearEndMonth: 3, yearEndOnFifthApril: true });
  });
});

describe("the details that moved out of onboarding", () => {
  // A tiny but real PNG: the logo's type is read from its bytes.
  const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
      "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
    "hex",
  );

  it("can each be filled in later, and the checklist ticks them off", async () => {
    await expect(completeOnboarding(form(soleTrader))).rejects.toThrow("NEXT_REDIRECT");
    const company = await theCompany();
    const before = await getDataOnboarding(company!.id, "sole_trader", "iso");
    expect(before.checklist.steps.find((s) => s.id === "business_details")?.state).toBe("todo");

    const settings = form({
      name: "Owner Plumbing",
      legalName: "Owner Business",
      yearEnd: "tax_year",
      financialYearStartMonth: "4",
      invoiceNumberPrefix: "OWNE",
      quoteNumberPrefix: "Q",
      orderNumberPrefix: "O",
      invoicePaymentTermsDays: "14",
      defaultVatRate: "20",
      defaultMileageRatePence: "45",
      addressLines: "2 Mill Lane\nYork",
      bankProvider: "other",
      bankName: "Test Bank",
      bankAccountName: "Owner Business",
      sortCode: "12-34-56",
      accountNumber: "12345678",
    });
    expect(await updateCompany(settings)).toMatchObject({ ok: true });
    const logo = new FormData();
    logo.set("logo", new File([PNG], "logo.png", { type: "image/png" }));
    expect(await uploadLogo(logo)).toMatchObject({ ok: true });

    const saved = await theCompany();
    expect(saved).toMatchObject({
      addressLines: "2 Mill Lane\nYork",
      bankName: "Test Bank",
      bankAccountName: "Owner Business",
      sortCode: expect.stringMatching(/12-?34-?56/),
      accountNumber: "12345678",
      logoUrl: expect.any(String),
    });
    const after = await getDataOnboarding(company!.id, "sole_trader", "iso");
    expect(after.checklist.steps.find((s) => s.id === "business_details")).toMatchObject({
      state: "done",
      detail: null,
    });
  });
});

describe("the VAT threshold note", () => {
  it("shows only near or over £90,000 for a business that isn't registered", () => {
    expect(vatThresholdNote("over_90k", false)).toMatch(/register for VAT within 30 days/);
    expect(vatThresholdNote("75k_90k", false)).toMatch(/getting close to £90,000/);
    expect(vatThresholdNote("over_90k", true)).toBeNull();
    expect(vatThresholdNote("50k_75k", false)).toBeNull();
    expect(vatThresholdNote(null, false)).toBeNull();
  });
});
