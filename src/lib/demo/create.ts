import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, companyBilling, users } from "@/db/schema";
import { DEMO_ACCOUNTANT_NAME, DEMO_PROFILES, type DemoStoryKey } from "@/lib/demo/story";
import { resetDemoCompany, type DemoResetResult } from "@/lib/demo/reset";
import { findUserByEmail, normalizeEmail, upsertMembership } from "@/lib/users";
import type { TenantRole } from "@/lib/roles";

export type CreateDemoResult = {
  companyId: string;
  created: boolean;
  reset: DemoResetResult;
};

/**
 * A user for the demo, by email. A new row has no Clerk id: the person's first
 * verified sign-in with that email claims it (see `ensureLocalUser`).
 */
export async function ensureDemoUser(email: string, name: string, role: TenantRole, companyId: string) {
  const existing = await findUserByEmail(email);
  let id = existing?.id;
  if (!id) {
    const [row] = await getDb()
      .insert(users)
      .values({ email: normalizeEmail(email), name, role, companyId })
      .returning({ id: users.id });
    id = row!.id;
  }
  await upsertMembership(id, companyId, role);
  return id;
}

/** A demo company's billing: Premium, free and without end, so nothing is ever charged. */
export async function grantDemoBilling(companyId: string, now: Date = new Date()): Promise<void> {
  await getDb()
    .insert(companyBilling)
    .values({
      companyId,
      plan: "premium",
      status: "active",
      access: "complimentary_unlimited",
      complimentaryGrantedAt: now,
      complimentaryNote: "Demo company",
    })
    .onConflictDoUpdate({
      target: companyBilling.companyId,
      set: {
        plan: "premium",
        status: "active",
        access: "complimentary_unlimited",
        complimentaryExpiresAt: null,
        complimentaryNote: "Demo company",
        updatedAt: now,
      },
    });
}

/**
 * Set up the demo company once: the company (flagged `is_demo`), complimentary
 * premium billing, the demo logins and the second director, then fill it with
 * data. Running it again reuses the same company and just resets it.
 */
export async function createDemoCompany(options: {
  adminEmail: string;
  accountantEmail: string;
  today?: string;
  /** The limited company unless given. */
  story?: DemoStoryKey;
}): Promise<CreateDemoResult> {
  const profile = DEMO_PROFILES[options.story ?? "ltd"];
  const db = getDb();
  let created = false;
  let [company] = await db
    .select({ id: companies.id, isDemo: companies.isDemo })
    .from(companies)
    // The shared demo, not a prospect's copy of it.
    .where(and(eq(companies.slug, profile.company.slugBase), isNull(companies.demoOwnerUserId)))
    .limit(1);
  if (company && !company.isDemo) {
    throw new Error(`A company with the slug ${profile.company.slugBase} exists but isn't a demo company.`);
  }
  if (!company) {
    [company] = await db
      .insert(companies)
      .values({
        entityType: profile.entityType,
        name: profile.company.name,
        legalName: profile.company.legalName,
        slug: profile.company.slugBase,
        isDemo: true,
      })
      .returning({ id: companies.id, isDemo: companies.isDemo });
    created = true;
  }
  const companyId = company!.id;

  await grantDemoBilling(companyId);

  await ensureDemoUser(options.adminEmail, profile.lead.name, "admin", companyId);
  await ensureDemoUser(profile.second.email, profile.second.name, "user", companyId);
  await ensureDemoUser(options.accountantEmail, DEMO_ACCOUNTANT_NAME, "accountant", companyId);

  const reset = await resetDemoCompany({ companyId, today: options.today });
  return { companyId, created, reset };
}
