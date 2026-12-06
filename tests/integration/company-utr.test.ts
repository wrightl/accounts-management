import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { companies, users } from "@/db/schema";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { seedCompany } from "@/lib/test/seed-company";
import { canStoreUtr, openUtr, sealUtr, utrNeedsSealing } from "@/lib/company-utr";
import { getCompany } from "@/lib/tenant";
import { getCompanySettings } from "@/lib/settings/queries";
import { updateCompany } from "@/actions/settings";
import { completeOnboarding } from "@/actions/onboarding";
import { isProductionDeploy, migration as sealCompanyUtrs } from "@/db/data-migrations/0007_seal_company_utrs";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    // Onboarding reads the plan chosen at sign-up: a trial, so nothing goes to Stripe.
    get: (name: string) => (name === "alfa_signup_plan" ? { name, value: '{"plan":"trial"}' } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_utr", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "owner@utr.example" },
    firstName: "Owner",
    lastName: "Test",
    publicMetadata: {},
  })),
}));

const KEY = Buffer.alloc(32, 3).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 4).toString("base64");
const UTR = "1234567890";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;

function setKeys(current: string | undefined, previous?: string) {
  if (current === undefined) delete process.env.SECRET_BOX_KEY;
  else process.env.SECRET_BOX_KEY = current;
  if (previous === undefined) delete process.env.SECRET_BOX_KEY_PREVIOUS;
  else process.env.SECRET_BOX_KEY_PREVIOUS = previous;
}

async function storedUtr(): Promise<string | null> {
  const [row] = await db.select({ utr: companies.utr }).from(companies).where(eq(companies.id, companyId));
  return row!.utr;
}

const migrationCtx = () => ({ db: db as unknown as Database, queueEffect: () => {} });

beforeEach(async () => {
  setKeys(KEY);
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  companyId = (await seedCompany(db)).id;
});

afterEach(async () => {
  setKeys(undefined);
  setTestDb(null);
  await ctx.client.close();
});

describe("UTR sealing", () => {
  it("round-trips a UTR and never stores it in the clear", () => {
    const sealed = sealUtr(` ${UTR} `)!;
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain(UTR);
    expect(openUtr(sealed)).toBe(UTR);
    expect(sealUtr("")).toBeNull();
    expect(sealUtr(null)).toBeNull();
    expect(openUtr(null)).toBeNull();
  });

  it("reads a UTR stored before sealing began as it is", () => {
    expect(openUtr(UTR)).toBe(UTR);
    expect(utrNeedsSealing(UTR)).toBe(true);
  });

  it("reads a value sealed with the previous key, and marks it for sealing again", () => {
    setKeys(OTHER_KEY);
    const old = sealUtr(UTR)!;
    setKeys(KEY, OTHER_KEY);
    expect(openUtr(old)).toBe(UTR);
    expect(utrNeedsSealing(old)).toBe(true);
    expect(utrNeedsSealing(sealUtr(UTR)!)).toBe(false);
  });

  it("reads a value whose key is gone as not added", () => {
    setKeys(OTHER_KEY);
    const old = sealUtr(UTR)!;
    setKeys(KEY);
    expect(openUtr(old)).toBeNull();
  });

  it("refuses to store a UTR without a key, but allows a blank one", () => {
    setKeys(undefined);
    expect(canStoreUtr(UTR)).toBe(false);
    expect(canStoreUtr("")).toBe(true);
  });

  it("getCompany and the settings open the UTR; the row holds it sealed", async () => {
    await db.update(companies).set({ utr: sealUtr(UTR) }).where(eq(companies.id, companyId));
    expect((await storedUtr())!.startsWith("v1.")).toBe(true);
    expect((await getCompany(companyId)).utr).toBe(UTR);
    expect((await getCompanySettings(companyId)).utr).toBe(UTR);
  });
});

describe("saving business settings", () => {
  beforeEach(async () => {
    await db.insert(users).values({
      companyId,
      clerkUserId: "user_clerk_utr",
      email: "owner@utr.example",
      name: "Owner",
      role: "admin",
    });
  });

  function settingsForm(utr: string): FormData {
    const form = new FormData();
    form.set("name", "Test Co");
    form.set("legalName", "Test Co Ltd");
    form.set("financialYearStartMonth", "4");
    form.set("invoiceNumberPrefix", "DD");
    form.set("quoteNumberPrefix", "Q");
    form.set("orderNumberPrefix", "O");
    form.set("invoicePaymentTermsDays", "14");
    form.set("defaultVatRate", "20");
    form.set("defaultMileageRatePence", "45");
    form.set("bankProvider", "other");
    form.set("bankName", "Test Bank");
    form.set("utr", utr);
    return form;
  }

  it("seals the UTR it saves", async () => {
    const result = await updateCompany(settingsForm(UTR));
    expect(result.ok).toBe(true);
    const stored = await storedUtr();
    expect(stored!.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain(UTR);
    expect((await getCompany(companyId)).utr).toBe(UTR);
  });

  it("keeps a UTR it can't open when other settings are saved with it blank", async () => {
    setKeys(OTHER_KEY);
    const lost = sealUtr(UTR)!;
    await db.update(companies).set({ utr: lost }).where(eq(companies.id, companyId));
    setKeys(KEY);
    expect((await getCompany(companyId)).utr).toBeNull();
    const result = await updateCompany(settingsForm(""));
    expect(result.ok).toBe(true);
    expect(await storedUtr()).toBe(lost);
  });

  it("saves other settings with an unchanged plaintext UTR and no key, leaving it as stored", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    setKeys(undefined);
    expect((await updateCompany(settingsForm(UTR))).ok).toBe(true);
    expect(await storedUtr()).toBe(UTR);
  });

  it("doesn't re-seal an unchanged UTR", async () => {
    const sealed = sealUtr(UTR)!;
    await db.update(companies).set({ utr: sealed }).where(eq(companies.id, companyId));
    expect((await updateCompany(settingsForm(UTR))).ok).toBe(true);
    expect(await storedUtr()).toBe(sealed);
  });

  it("clears a UTR that opened when the form sends it blank", async () => {
    await db.update(companies).set({ utr: sealUtr(UTR) }).where(eq(companies.id, companyId));
    expect((await updateCompany(settingsForm(""))).ok).toBe(true);
    expect(await storedUtr()).toBeNull();
  });

  it("refuses a UTR when no key is set, and saves nothing", async () => {
    setKeys(undefined);
    const result = await updateCompany(settingsForm(UTR));
    expect(result.ok).toBe(false);
    expect(await storedUtr()).toBeNull();
  });
});

describe("data migration 0007_seal_company_utrs", () => {
  it("seals plaintext UTRs and leaves them readable", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    await sealCompanyUtrs.up(migrationCtx());
    const stored = await storedUtr();
    expect(stored!.startsWith("v1.")).toBe(true);
    expect(openUtr(stored)).toBe(UTR);
  });

  it("is safe to run twice: a value already sealed is left alone", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    await sealCompanyUtrs.up(migrationCtx());
    const first = await storedUtr();
    await sealCompanyUtrs.up(migrationCtx());
    expect(await storedUtr()).toBe(first);
  });

  it("seals again a value sealed with the previous key", async () => {
    setKeys(OTHER_KEY);
    const old = sealUtr(UTR)!;
    await db.update(companies).set({ utr: old }).where(eq(companies.id, companyId));
    setKeys(KEY, OTHER_KEY);
    await sealCompanyUtrs.up(migrationCtx());
    const stored = await storedUtr();
    expect(stored).not.toBe(old);
    expect(utrNeedsSealing(stored!)).toBe(false);
    expect(openUtr(stored)).toBe(UTR);
  });

  it("leaves a value it can't open alone", async () => {
    setKeys(OTHER_KEY);
    const lost = sealUtr(UTR)!;
    await db.update(companies).set({ utr: lost }).where(eq(companies.id, companyId));
    setKeys(KEY);
    await sealCompanyUtrs.up(migrationCtx());
    expect(await storedUtr()).toBe(lost);
  });

  it("keeps a UTR saved between its read and its write", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    const newer = sealUtr("9876543210")!;
    // Someone saves a new UTR after the migration has read the old one.
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "update") return Reflect.get(target, prop, receiver);
        return (table: typeof companies) => {
          const builder = target.update(table);
          return {
            set: (values: Partial<typeof companies.$inferInsert>) => ({
              where: async (where: Parameters<ReturnType<typeof builder.set>["where"]>[0]) => {
                await target.update(companies).set({ utr: newer }).where(eq(companies.id, companyId));
                return builder.set(values).where(where);
              },
            }),
          };
        };
      },
    });
    await sealCompanyUtrs.up({ db: racing as unknown as Database, queueEffect: () => {} });
    expect(await storedUtr()).toBe(newer);
  });

  it("without a key, leaves plaintext outside production and fails in production", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    setKeys(undefined);
    await sealCompanyUtrs.up(migrationCtx());
    expect(await storedUtr()).toBe(UTR);

    vi.stubEnv("VERCEL_ENV", "production");
    try {
      await expect(sealCompanyUtrs.up(migrationCtx())).rejects.toThrow(/SECRET_BOX_KEY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("without a key, fails on a production host outside Vercel but not on a Vercel preview", async () => {
    await db.update(companies).set({ utr: UTR }).where(eq(companies.id, companyId));
    setKeys(undefined);
    try {
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("NODE_ENV", "production");
      await expect(sealCompanyUtrs.up(migrationCtx())).rejects.toThrow(/SECRET_BOX_KEY/);

      // Vercel Preview builds run with NODE_ENV=production too.
      vi.stubEnv("VERCEL_ENV", "preview");
      await sealCompanyUtrs.up(migrationCtx());
      expect(await storedUtr()).toBe(UTR);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("knows a production deploy from its environment", () => {
    expect(isProductionDeploy({ VERCEL_ENV: "production", NODE_ENV: "production" })).toBe(true);
    expect(isProductionDeploy({ VERCEL_ENV: "preview", NODE_ENV: "production" })).toBe(false);
    expect(isProductionDeploy({ NODE_ENV: "production" })).toBe(true);
    expect(isProductionDeploy({ NODE_ENV: "development" })).toBe(false);
    expect(isProductionDeploy({ NODE_ENV: "test" })).toBe(false);
  });
});

describe("onboarding a sole trader", () => {
  beforeEach(async () => {
    await db.insert(users).values({
      clerkUserId: "user_clerk_utr",
      email: "owner@utr.example",
      name: "Owner",
      role: "pending",
      termsAcceptedVersion: LEGAL_TERMS_VERSION,
      termsAcceptedAt: new Date(),
    });
  });

  function onboardingForm(utr: string): FormData {
    const form = new FormData();
    form.set("entityType", "sole_trader");
    form.set("userName", "Owner Test");
    form.set("name", "Owner Trading");
    form.set("legalName", "Owner Test");
    form.set("financialYearEndMonth", "3");
    form.set("utr", utr);
    form.set("vatRegistered", "no");
    return form;
  }

  async function ownerTrading() {
    return db.select().from(companies).where(eq(companies.name, "Owner Trading"));
  }

  it("stores the UTR sealed", async () => {
    await completeOnboarding(onboardingForm(UTR));
    const [company] = await ownerTrading();
    expect(company!.utr!.startsWith("v1.")).toBe(true);
    expect(company!.utr).not.toContain(UTR);
    expect(openUtr(company!.utr)).toBe(UTR);
  });

  it("refuses a UTR when no key is set, and creates no company", async () => {
    setKeys(undefined);
    const result = await completeOnboarding(onboardingForm(UTR));
    expect(result.ok).toBe(false);
    expect(await ownerTrading()).toHaveLength(0);
  });
});
