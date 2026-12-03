import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * People who came for the demo are sent from onboarding back to the demo
 * picker by a cookie, until they open a demo or choose their own business.
 */

const jar = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn((name: string) => (values.has(name) ? { name, value: values.get(name)! } : undefined)),
    set: vi.fn((name: string, value: string) => void values.set(name, value)),
    delete: vi.fn((name: string) => void values.delete(name)),
  };
});
const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  requireActionUser: vi.fn(),
  createDemoCopy: vi.fn(),
  openDemoCopy: vi.fn(),
  setOwnName: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db", () => ({ hasDatabaseClient: () => false }));
vi.mock("@/lib/auth", () => ({
  requireUser: mocks.requireUser,
  requireActionUser: mocks.requireActionUser,
  requireActionPermission: vi.fn(),
}));
vi.mock("@/lib/platform", () => ({ isPlatformAdmin: () => false }));
vi.mock("@/lib/users", async () => {
  const { LEGAL_TERMS_VERSION } = await import("@/lib/legal");
  return {
    ensureLocalUser: vi.fn().mockResolvedValue("local-1"),
    // Has agreed to the current terms, so the gate lets them through.
    findLocalUser: vi.fn().mockResolvedValue({ termsAcceptedVersion: LEGAL_TERMS_VERSION }),
  };
});
vi.mock("@/lib/demo/copy", () => ({
  DEMO_COPY_CREATED_ACTION: "demo_copy.created",
  createDemoCopy: mocks.createDemoCopy,
  openDemoCopy: mocks.openDemoCopy,
  hasRealCompany: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/users/own-name", () => ({ setOwnName: mocks.setOwnName }));
vi.mock("@/lib/demo/reset", () => ({ NotDemoCompanyError: class extends Error {}, resetDemoCompany: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ hitRateLimit: vi.fn() }));
vi.mock("@/lib/billing/catalog", () => ({ getStripeCatalog: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/companies-house/client", () => ({ companiesHouseConfigured: () => false }));
vi.mock("@/components/onboarding/onboarding-form", () => ({ OnboardingForm: () => null }));
vi.mock("@/components/brand/logo", () => ({ Logo: () => null }));

import OnboardingPage from "@/app/onboarding/page";
import { chooseOwnBusiness, rememberDemoIntent } from "@/actions/demo-intent";
import { startDemoCopy } from "@/actions/demo";
import { DEMO_INTENT_COOKIE } from "@/lib/demo/intent";

beforeEach(() => {
  mocks.requireUser.mockResolvedValue({ userId: "u1", email: "a@example.com", companyId: null });
  mocks.setOwnName.mockResolvedValue({ ok: true, id: "local-1" });
});

afterEach(() => {
  jar.values.clear();
  vi.clearAllMocks();
});

describe("onboarding", () => {
  it("sends someone who came for the demo to the demo picker", async () => {
    jar.values.set(DEMO_INTENT_COOKIE, "1");
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/demo");
  });

  it("shows company setup to everyone else", async () => {
    await expect(OnboardingPage()).resolves.toBeTruthy();
  });
});

describe("demo intent actions", () => {
  it("remembers the demo choice", async () => {
    await rememberDemoIntent();
    expect(jar.values.get(DEMO_INTENT_COOKIE)).toBe("1");
  });

  it("forgets it when they choose their own business, so onboarding doesn't send them back", async () => {
    jar.values.set(DEMO_INTENT_COOKIE, "1");
    await expect(chooseOwnBusiness()).rejects.toThrow("REDIRECT:/onboarding");
    expect(jar.values.has(DEMO_INTENT_COOKIE)).toBe(false);
  });

  it("forgets it once they open a demo copy", async () => {
    jar.values.set(DEMO_INTENT_COOKIE, "1");
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: "Pat Prospect" } });
    mocks.createDemoCopy.mockResolvedValue({ ok: true, companyId: "c1", created: false });
    await expect(startDemoCopy("ltd")).rejects.toThrow("REDIRECT:/dashboard");
    expect(jar.values.has(DEMO_INTENT_COOKIE)).toBe(false);
  });

  it("keeps it when the demo copy can't be built", async () => {
    jar.values.set(DEMO_INTENT_COOKIE, "1");
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: "Pat Prospect" } });
    mocks.createDemoCopy.mockResolvedValue({ ok: false, error: "Try again" });
    await expect(startDemoCopy("ltd")).resolves.toEqual({ ok: false, error: "Try again" });
    expect(jar.values.has(DEMO_INTENT_COOKIE)).toBe(true);
  });
});

describe("asking for a name when starting a demo", () => {
  it("saves the name someone gives, then builds their demo", async () => {
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: null } });
    mocks.createDemoCopy.mockResolvedValue({ ok: true, companyId: "c1", created: false });
    await expect(startDemoCopy("ltd", "  Pat Prospect ")).rejects.toThrow("REDIRECT:/dashboard");
    expect(mocks.setOwnName).toHaveBeenCalledWith("local-1", "Pat Prospect");
  });

  it("refuses without building anything when they have no name and give none", async () => {
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: "  " } });
    await expect(startDemoCopy("ltd", "")).resolves.toMatchObject({ ok: false, fieldErrors: { name: "Enter your name." } });
    expect(mocks.createDemoCopy).not.toHaveBeenCalled();
    expect(mocks.setOwnName).not.toHaveBeenCalled();
  });

  it("doesn't need one from someone who already has a name", async () => {
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: "Pat Prospect" } });
    mocks.createDemoCopy.mockResolvedValue({ ok: true, companyId: "c1", created: false });
    await expect(startDemoCopy("ltd")).rejects.toThrow("REDIRECT:/dashboard");
    expect(mocks.setOwnName).not.toHaveBeenCalled();
  });

  it("builds nothing when the name can't be saved", async () => {
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: null } });
    mocks.setOwnName.mockResolvedValue({ ok: false, error: "Clerk said no" });
    await expect(startDemoCopy("ltd", "Pat")).resolves.toEqual({ ok: false, error: "Clerk said no" });
    expect(mocks.createDemoCopy).not.toHaveBeenCalled();
  });

  it("refuses a name that's too long", async () => {
    mocks.requireActionUser.mockResolvedValue({ ok: true, user: { userId: "u1", name: null } });
    const result = await startDemoCopy("ltd", "x".repeat(201));
    expect(result).toMatchObject({ ok: false, fieldErrors: { name: expect.any(String) } });
    expect(mocks.createDemoCopy).not.toHaveBeenCalled();
  });
});
