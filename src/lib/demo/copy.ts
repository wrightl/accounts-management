import "server-only";
import { revokeAllBankConnections } from "@/lib/bank/feeds/connections";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, companyMemberships, users } from "@/db/schema";
import { deleteCompanyById } from "@/lib/companies/delete";
import { ensureDemoUser, grantDemoBilling } from "@/lib/demo/create";
import { resetDemoCompany } from "@/lib/demo/reset";
import { lockDemoReset, wipeDemoCompanyData } from "@/lib/demo/wipe";
import { DEMO_ACCOUNTANT_NAME, DEMO_PROFILES, demoCharacterEmail, type DemoStoryKey } from "@/lib/demo/story";
export { DEMO_COPY_CREATED_ACTION } from "@/lib/demo/story";
import { uniquifyCompanySlug } from "@/lib/expenses/inbound-mailbox";
import { logPlatformEvent } from "@/lib/platform-log";
import { hitRateLimit } from "@/lib/rate-limit";
import { upsertMembership } from "@/lib/users";

/**
 * A prospect's own copy of a demo business: built for them alone, with them
 * as its admin, and deleted after DEMO_COPY_DAYS. Nobody else sees what they
 * change, and their own account is never touched when it goes.
 */

/** How long a demo copy lasts. */
export const DEMO_COPY_DAYS = 14;

/** New demo copies allowed across everyone per hour, so sign-ups can't run up the build cost. */
export const DEMO_COPIES_PER_HOUR = 60;

/** New demo copies one person may start per hour: two businesses, plus room to retry a failed build. */
export const DEMO_COPIES_PER_USER_PER_HOUR = 4;

/**
 * How long a copy may stay unfinished before it's taken to be abandoned (its
 * build cut off by a timeout, crash or deploy) and is rebuilt. Longer than the
 * page's 300-second limit, so a build still running is never pulled away.
 */
export const DEMO_BUILD_STALE_MS = 10 * 60 * 1000;

const STILL_BUILDING = "Your demo is still being built. Give it a minute, then try again.";

export type DemoCopy = { companyId: string; expiresAt: Date | null };

type DemoCopyRow = DemoCopy & { readyAt: Date | null; createdAt: Date };

/** The person's copy of a demo business, finished or not. */
async function findDemoCopyRow(ownerUserId: string, story: DemoStoryKey): Promise<DemoCopyRow | null> {
  const [row] = await getDb()
    .select({
      companyId: companies.id,
      expiresAt: companies.demoExpiresAt,
      readyAt: companies.demoReadyAt,
      createdAt: companies.createdAt,
    })
    .from(companies)
    .where(
      and(
        eq(companies.demoOwnerUserId, ownerUserId),
        eq(companies.isDemo, true),
        eq(companies.entityType, DEMO_PROFILES[story].entityType),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The prospect's copy of a demo business, if they have one that has finished building. */
export async function findDemoCopy(ownerUserId: string, story: DemoStoryKey): Promise<DemoCopy | null> {
  const row = await findDemoCopyRow(ownerUserId, story);
  return row?.readyAt ? { companyId: row.companyId, expiresAt: row.expiresAt } : null;
}

export type CreateDemoCopyResult =
  | { ok: true; companyId: string; created: boolean }
  | { ok: false; error: string };

/**
 * Build a demo business for this person and make them its admin. Someone who
 * already has a copy of that business gets it back rather than a second one;
 * the unique index on owner and business type holds that even when two
 * requests race. Doesn't switch them to it: the caller does, once it's ready.
 */
export async function createDemoCopy(params: {
  ownerUserId: string;
  story: DemoStoryKey;
  today?: string;
  now?: Date;
}): Promise<CreateDemoCopyResult> {
  const { ownerUserId, story } = params;
  const now = params.now ?? new Date();
  const existing = await findDemoCopyRow(ownerUserId, story);
  if (existing?.readyAt) return { ok: true, companyId: existing.companyId, created: false };
  if (existing) {
    if (now.getTime() - existing.createdAt.getTime() < DEMO_BUILD_STALE_MS) return { ok: false, error: STILL_BUILDING };
    // Abandoned part way: clear it away and build it again.
    await deleteDemoCopy(existing.companyId, "demo.copy.abandoned");
  }

  // The person's own limit first, so someone retrying doesn't use up everyone else's.
  const mine = await hitRateLimit(`demo-copy:user:${ownerUserId}`, {
    limit: DEMO_COPIES_PER_USER_PER_HOUR,
    windowSeconds: 60 * 60,
  });
  if (!mine.allowed) {
    return { ok: false, error: "You've started several demos in the last hour. Try again later." };
  }
  const everyone = await hitRateLimit("demo-copy:global", { limit: DEMO_COPIES_PER_HOUR, windowSeconds: 60 * 60 });
  if (!everyone.allowed) {
    return { ok: false, error: "A lot of people are exploring the demo right now. Try again in a few minutes." };
  }

  const profile = DEMO_PROFILES[story];
  const expiresAt = new Date(now.getTime() + DEMO_COPY_DAYS * 24 * 60 * 60 * 1000);
  const db = getDb();
  const [company] = await db
    .insert(companies)
    .values({
      entityType: profile.entityType,
      name: profile.company.name,
      legalName: profile.company.legalName,
      // Never the shared demo's own slug, which the demo script looks it up by.
      slug: await uniquifyCompanySlug(`${profile.company.slugBase}-copy-${randomUUID().slice(0, 8)}`),
      isDemo: true,
      demoOwnerUserId: ownerUserId,
      demoExpiresAt: expiresAt,
    })
    // Only the one-copy-per-person index: any other clash is a real error.
    .onConflictDoNothing({
      target: [companies.demoOwnerUserId, companies.entityType],
      where: isNotNull(companies.demoOwnerUserId),
    })
    .returning({ id: companies.id });
  if (!company) {
    // Another request got there first and is building it.
    const other = await findDemoCopy(ownerUserId, story);
    return other ? { ok: true, companyId: other.companyId, created: false } : { ok: false, error: STILL_BUILDING };
  }
  const companyId = company.id;

  try {
    await grantDemoBilling(companyId, now);
    await upsertMembership(ownerUserId, companyId, "admin");
    await ensureDemoUser(demoCharacterEmail(companyId, "second"), profile.second.name, "user", companyId);
    await ensureDemoUser(demoCharacterEmail(companyId, "accountant"), DEMO_ACCOUNTANT_NAME, "accountant", companyId);
    await resetDemoCompany({ companyId, today: params.today, actorUserId: ownerUserId });
    await db.update(companies).set({ demoReadyAt: new Date() }).where(eq(companies.id, companyId));
  } catch (err) {
    // Half-built: take it away again, keeping the person's own account.
    await deleteDemoCopy(companyId).catch(() => undefined);
    throw err;
  }
  return { ok: true, companyId, created: true };
}

/** Whether a company is a prospect's demo copy, which can be deleted without touching anyone's account. */
export function isDemoCopy(company: { isDemo: boolean; demoExpiresAt: Date | null }): boolean {
  return company.isDemo && company.demoExpiresAt !== null;
}

/**
 * Delete a prospect's demo copy. Its made-up people go with it; the owner and
 * anyone else who signed up keep their accounts and other companies.
 */
export async function deleteDemoCopy(companyId: string, auditAction = "demo.copy.deleted"): Promise<boolean> {
  const [row] = await getDb()
    .select({ name: companies.name, isDemo: companies.isDemo, demoExpiresAt: companies.demoExpiresAt })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  // Only a prospect's copy, known by its expiry date rather than its owner, who
  // may have been deleted since. Never a real company, nor the demos we keep.
  if (!row || !isDemoCopy(row)) return false;
  // Withdraw any bank feed a prospect connected before its rows are wiped.
  await revokeAllBankConnections(companyId);
  // Clear its records in an order the restricting foreign keys allow (expenses
  // in a reimbursement can't go first), then delete the company itself.
  await getDb().transaction(async (tx) => {
    await lockDemoReset(tx, companyId);
    await wipeDemoCompanyData(tx, companyId);
  });
  const result = await deleteCompanyById(companyId, row.name, { keepSignedUpUsers: true, auditAction });
  return result.ok;
}

/**
 * Keep a demo copy for `days` more, counted from its current expiry or from
 * now if that has passed. Returns the new expiry, or null when the company
 * isn't a prospect's copy (the demos we keep have no expiry to move).
 */
export async function extendDemoCopy(companyId: string, days: number, now: Date = new Date()): Promise<Date | null> {
  const [row] = await getDb()
    .select({ isDemo: companies.isDemo, demoExpiresAt: companies.demoExpiresAt })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!row || !isDemoCopy(row)) return null;
  const from = Math.max(row.demoExpiresAt!.getTime(), now.getTime());
  const expiresAt = new Date(from + days * 24 * 60 * 60 * 1000);
  await getDb().update(companies).set({ demoExpiresAt: expiresAt }).where(eq(companies.id, companyId));
  return expiresAt;
}

/** Delete every demo copy past its expiry; for the daily cron. */
export async function expireDemoCopies(now: Date = new Date()): Promise<{ deleted: number; failed: number }> {
  const due = await getDb()
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.isDemo, true), isNotNull(companies.demoExpiresAt), lt(companies.demoExpiresAt, now)))
    .orderBy(asc(companies.demoExpiresAt));
  let deleted = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      if (await deleteDemoCopy(id, "demo.copy.expired")) deleted++;
    } catch (err) {
      failed++;
      await logPlatformEvent({
        level: "error",
        source: "demo.copy.expire",
        message: err instanceof Error ? err.message : String(err),
        companyId: id,
        // Drizzle wraps the database error; its cause says what actually went wrong.
        meta: { cause: err instanceof Error && err.cause instanceof Error ? err.cause.message : null },
      });
    }
  }
  return { deleted, failed };
}

/**
 * Whether the person belongs to a company that isn't a demo. Someone whose
 * only companies are demo copies still needs to set up their own.
 */
export async function hasRealCompany(userId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: companyMemberships.companyId })
    .from(companyMemberships)
    .innerJoin(companies, eq(companies.id, companyMemberships.companyId))
    .where(and(eq(companyMemberships.userId, userId), eq(companies.isDemo, false)))
    .limit(1);
  return !!row;
}

/** Make the copy the person's open company, as switching companies does. */
export async function openDemoCopy(ownerUserId: string, companyId: string): Promise<void> {
  await getDb()
    .update(users)
    .set({ companyId, role: "admin" })
    .where(eq(users.id, ownerUserId));
}
