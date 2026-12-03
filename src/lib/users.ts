import "server-only";
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, companyMemberships, users } from "@/db/schema";
import { DEFAULT_ROLE, isRole, isTenantRole, PLATFORM_ADMIN_ROLE, type Role, type TenantRole } from "@/lib/roles";
import { isPlatformAdminEmail, resolvePlatformAdmin } from "@/lib/bootstrap";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { type ListPaging, type Paged, fetchPage } from "@/lib/list-paging";

export class PlatformAdminCompanyError extends Error {
  constructor(message = "Platform operators cannot join a company.") {
    super(message);
    this.name = "PlatformAdminCompanyError";
  }
}

export interface LocalUser {
  id: string;
  clerkUserId: string | null;
  email: string;
  name: string | null;
  role: Role;
  companyId: string | null;
  expenseInboundSlug: string | null;
  uiPrefs: Record<string, unknown>;
  termsAcceptedVersion: string | null;
  termsAcceptedAt: Date | null;
}

export interface Identity {
  userId: string;
  email: string | null;
  /** Clerk says the person owns `email`. Unless true, the email grants nothing. */
  emailVerified?: boolean;
  name: string | null;
}

export interface UserMembership {
  companyId: string;
  companyName: string;
  logoUrl: string | null;
  role: TenantRole;
  /** A demo company, shown as such in the company switcher. */
  isDemo: boolean;
}

function mapUserRow(row: typeof users.$inferSelect): LocalUser {
  return {
    id: row.id,
    clerkUserId: row.clerkUserId,
    email: row.email,
    name: row.name,
    role: isRole(row.role) ? row.role : DEFAULT_ROLE,
    companyId: row.companyId ?? null,
    expenseInboundSlug: row.expenseInboundSlug ?? null,
    uiPrefs: (row.uiPrefs as Record<string, unknown> | null) ?? {},
    termsAcceptedVersion: row.termsAcceptedVersion ?? null,
    termsAcceptedAt: row.termsAcceptedAt ?? null,
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Prefer a non-empty Clerk name; otherwise keep the local value. */
function resolveDisplayName(
  identityName: string | null | undefined,
  localName: string | null,
): string | null {
  const trimmed = identityName?.trim();
  return trimmed || localName;
}

export async function getUser(id: string): Promise<LocalUser | null> {
  const db = getDb();
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? mapUserRow(row) : null;
}

export async function findUserByEmail(email: string): Promise<LocalUser | null> {
  const normalised = normalizeEmail(email);
  const db = getDb();
  const [row] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${normalised}`)
    .limit(1);
  return row ? mapUserRow(row) : null;
}

export async function findLocalUser(clerkUserId: string): Promise<LocalUser | null> {
  const db = getDb();
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, clerkUserId))
    .limit(1);
  const row = existing[0];
  if (!row) return null;
  return mapUserRow(row);
}

/** Record that the signed-in person agreed to the current Terms and Privacy Notice. */
export async function recordTermsAcceptance(clerkUserId: string): Promise<void> {
  const db = getDb();
  await db
    .update(users)
    .set({ termsAcceptedVersion: LEGAL_TERMS_VERSION, termsAcceptedAt: new Date() })
    .where(eq(users.clerkUserId, clerkUserId));
}

/** Look up the local users row without inserting. Safe on read paths. */
export async function findLocalUserId(clerkUserId: string): Promise<string | null> {
  const local = await findLocalUser(clerkUserId);
  return local?.id ?? null;
}

export async function getMembership(
  userId: string,
  companyId: string,
): Promise<{ role: TenantRole } | null> {
  const db = getDb();
  const [row] = await db
    .select({ role: companyMemberships.role })
    .from(companyMemberships)
    .where(
      and(
        eq(companyMemberships.userId, userId),
        eq(companyMemberships.companyId, companyId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return { role: isTenantRole(row.role) ? row.role : DEFAULT_ROLE };
}

export async function countUserMemberships(userId: string): Promise<number> {
  const db = getDb();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(companyMemberships)
    .where(eq(companyMemberships.userId, userId));
  return row?.count ?? 0;
}

/** List companies the user belongs to (for the nav switcher). */
export async function listUserMemberships(
  userId: string,
): Promise<UserMembership[]> {
  const db = getDb();
  const rows = await db
    .select({
      companyId: companyMemberships.companyId,
      companyName: companies.name,
      logoUrl: companies.logoUrl,
      role: companyMemberships.role,
      isDemo: companies.isDemo,
    })
    .from(companyMemberships)
    .innerJoin(companies, eq(companies.id, companyMemberships.companyId))
    .where(eq(companyMemberships.userId, userId))
    .orderBy(asc(companies.name));
  return rows.map((row) => ({
    companyId: row.companyId,
    companyName: row.companyName,
    logoUrl: row.logoUrl,
    role: isTenantRole(row.role) ? row.role : DEFAULT_ROLE,
    isDemo: row.isDemo,
  }));
}

/**
 * Upsert a membership. Does not change `users.companyId` unless the user has
 * no selected company yet. Refuses platform operators.
 */
export async function upsertMembership(
  userId: string,
  companyId: string,
  role: TenantRole,
): Promise<void> {
  if (!isTenantRole(role)) {
    throw new Error("Invalid company membership role");
  }

  const db = getDb();
  const [target] = await db
    .select({ role: users.role, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (
    target &&
    resolvePlatformAdmin({
      role: target.role,
      email: target.email,
    })
  ) {
    throw new PlatformAdminCompanyError();
  }

  const existing = await getMembership(userId, companyId);
  if (existing) {
    await db
      .update(companyMemberships)
      .set({ role })
      .where(
        and(
          eq(companyMemberships.userId, userId),
          eq(companyMemberships.companyId, companyId),
        ),
      );
  } else {
    await db.insert(companyMemberships).values({ userId, companyId, role });
  }

  // Founders get a short address for emailing in receipts.
  if (role === "admin" || role === "user") {
    const { ensureInboundAlias } = await import("@/lib/expenses/inbound-mailbox");
    await ensureInboundAlias(userId, companyId);
  }

  const [user] = await db
    .select({ companyId: users.companyId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (user && !user.companyId) {
    await db
      .update(users)
      .set({ companyId, role })
      .where(eq(users.id, userId));
  } else if (user?.companyId === companyId) {
    await db.update(users).set({ role }).where(eq(users.id, userId));
  }
}

/**
 * Remove membership for a company. If it was the active company, retarget
 * `users.companyId` to another membership (or null). Returns whether the
 * user still has any memberships left.
 */
export async function removeMembership(
  userId: string,
  companyId: string,
): Promise<{ remaining: number }> {
  const db = getDb();
  await db
    .delete(companyMemberships)
    .where(
      and(
        eq(companyMemberships.userId, userId),
        eq(companyMemberships.companyId, companyId),
      ),
    );

  const remaining = await listUserMemberships(userId);
  const [user] = await db
    .select({ companyId: users.companyId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (user?.companyId === companyId) {
    const next = remaining[0];
    await db
      .update(users)
      .set({
        companyId: next?.companyId ?? null,
        role: next?.role ?? DEFAULT_ROLE,
      })
      .where(eq(users.id, userId));
  }

  return { remaining: remaining.length };
}

/** List users who are members of a company (membership role, not selected). */
function companyUsersQuery(companyId: string) {
  return getDb()
    .select({
      id: users.id,
      clerkUserId: users.clerkUserId,
      email: users.email,
      name: users.name,
      role: companyMemberships.role,
      companyId: companyMemberships.companyId,
      expenseInboundSlug: users.expenseInboundSlug,
      uiPrefs: users.uiPrefs,
      termsAcceptedVersion: users.termsAcceptedVersion,
      termsAcceptedAt: users.termsAcceptedAt,
    })
    .from(companyMemberships)
    .innerJoin(users, eq(users.id, companyMemberships.userId))
    .where(eq(companyMemberships.companyId, companyId))
    .orderBy(asc(users.email), asc(users.id));
}

function toLocalUser(row: Awaited<ReturnType<typeof companyUsersQuery>>[number]): LocalUser {
  return {
    id: row.id,
    clerkUserId: row.clerkUserId,
    email: row.email,
    name: row.name,
    role: isTenantRole(row.role) ? row.role : DEFAULT_ROLE,
    companyId: row.companyId,
    expenseInboundSlug: row.expenseInboundSlug ?? null,
    uiPrefs: (row.uiPrefs as Record<string, unknown> | null) ?? {},
    termsAcceptedVersion: row.termsAcceptedVersion ?? null,
    termsAcceptedAt: row.termsAcceptedAt ?? null,
  };
}

export async function listUsers(companyId: string): Promise<LocalUser[]> {
  return (await companyUsersQuery(companyId)).map(toLocalUser);
}

/** One page of the company's members, by email. */
export async function listUserPage(companyId: string, paging: ListPaging): Promise<Paged<LocalUser>> {
  const page = await fetchPage(
    paging,
    async () =>
      (
        await getDb()
          .select({ n: count() })
          .from(companyMemberships)
          .where(eq(companyMemberships.companyId, companyId))
      )[0]?.n ?? 0,
    ({ limit, offset }) => companyUsersQuery(companyId).limit(limit).offset(offset),
  );
  return { ...page, rows: page.rows.map(toLocalUser) };
}

export async function countAdminUsers(companyId: string): Promise<number> {
  const db = getDb();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(companyMemberships)
    .where(
      and(
        eq(companyMemberships.role, "admin"),
        eq(companyMemberships.companyId, companyId),
      ),
    );
  return row?.count ?? 0;
}

/**
 * Ensure a local `users` row exists. Inserts as pending (company via onboarding
 * or invite). Claims a seeded/invited row (same email, no Clerk id) instead of
 * inserting a duplicate. Updates email/name only — never overwrites role from Clerk.
 * New self-serve users get companyId = null until onboarding.
 * Platform allowlist emails get role `platform_admin` on insert.
 *
 * Claiming a row and the platform role both need a verified email: an invite
 * is only as safe as the proof that the person signing in owns the address.
 * Unverified, they get a plain pending row; a later verified sign-in can't
 * claim then, so Clerk should require verification at sign-up.
 */
export async function ensureLocalUser(identity: Identity): Promise<string> {
  const db = getDb();
  const existing = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.clerkUserId, identity.userId))
    .limit(1);

  if (existing[0]) {
    const patch: { email?: string; name?: string | null } = {};
    if (identity.email && identity.email !== existing[0].email) {
      patch.email = identity.email;
    }
    const name = resolveDisplayName(identity.name, existing[0].name);
    if (name !== existing[0].name) {
      patch.name = name;
    }
    if (Object.keys(patch).length > 0) {
      await db.update(users).set(patch).where(eq(users.id, existing[0].id));
    }
    return existing[0].id;
  }

  const verified = identity.emailVerified === true;
  const normalisedEmail = identity.email?.trim().toLowerCase();
  if (normalisedEmail && verified) {
    const [seeded] = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(sql`lower(${users.email}) = ${normalisedEmail}`, isNull(users.clerkUserId)))
      .limit(1);

    if (seeded) {
      const [claimed] = await db
        .update(users)
        .set({
          clerkUserId: identity.userId,
          email: identity.email ?? normalisedEmail,
          name: resolveDisplayName(identity.name, seeded.name),
        })
        .where(eq(users.id, seeded.id))
        .returning({
          id: users.id,
          companyId: users.companyId,
          invitedByUserId: users.invitedByUserId,
          name: users.name,
          email: users.email,
        });

      if (claimed?.companyId) {
        try {
          const { notify } = await import("@/lib/notifications");
          const display =
            claimed.name?.trim() || claimed.email || "A new teammate";
          await notify({
            companyId: claimed.companyId,
            type: "user.invite.accepted",
            title: `${display} accepted their invite`,
            body: "They can now sign in to the company workspace.",
            href: "/users",
            entityType: "user",
            entityId: claimed.id,
            roles: ["admin"],
            extraUserIds: claimed.invitedByUserId
              ? [claimed.invitedByUserId]
              : [],
          });
        } catch (notifyErr) {
          console.warn(
            JSON.stringify({
              level: "warn",
              msg: "notification.invite_accepted_failed",
              error:
                notifyErr instanceof Error
                  ? notifyErr.message
                  : String(notifyErr),
            }),
          );
        }
      }

      return claimed.id;
    }
  }

  const [created] = await db
    .insert(users)
    .values({
      clerkUserId: identity.userId,
      email: identity.email ?? `${identity.userId}@clerk.local`,
      name: identity.name?.trim() || null,
      role: verified && isPlatformAdminEmail(identity.email) ? PLATFORM_ADMIN_ROLE : DEFAULT_ROLE,
      companyId: null,
    })
    .returning({ id: users.id });

  return created.id;
}

/** Attach a user to a company (onboarding or invite claim). */
export async function assignUserCompany(
  localUserId: string,
  companyId: string,
  options?: { role?: TenantRole; name?: string | null },
): Promise<void> {
  const db = getDb();
  const [current] = await db
    .select()
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  if (!current) return;

  if (
    resolvePlatformAdmin({
      role: current.role,
      email: current.email,
    })
  ) {
    throw new PlatformAdminCompanyError();
  }

  const role: TenantRole = options?.role
    ?? (isTenantRole(current.role) ? current.role : DEFAULT_ROLE);
  if (!isTenantRole(role)) {
    throw new PlatformAdminCompanyError();
  }
  const name =
    options?.name !== undefined
      ? options.name?.trim() || null
      : current.name;

  const patch: {
    companyId: string;
    role?: TenantRole;
    name?: string | null;
  } = { companyId, role };
  if (options?.name !== undefined) {
    patch.name = name;
  }

  await db.update(users).set(patch).where(eq(users.id, localUserId));
  await upsertMembership(localUserId, companyId, role);
}
