import "server-only";
import { auth, currentUser } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import {
  type Role,
  type Permission,
  DEFAULT_ROLE,
  SUPPORT_VIEW_PERMISSIONS,
  can,
} from "./roles";
import { hasDatabaseClient, getDb } from "@/db";
import { companies, type EntityType } from "@/db/schema";
import { findLocalUser } from "@/lib/users";
import { resolvePlatformAdmin } from "@/lib/bootstrap";
import { clerkErrorMessage } from "@/lib/clerk-invite";
import { DEMO_BLOCKED_PERMISSIONS, DEMO_REFUSAL } from "@/lib/demo/guard";
import {
  recordSupportView,
  resolveSupportView,
  SUPPORT_READ_ONLY_ERROR,
  type SupportView,
} from "@/lib/support/access";

type ClerkUser = Awaited<ReturnType<typeof currentUser>>;

export interface SessionUser {
  userId: string;
  email: string | null;
  /**
   * Clerk says the person proved they own `email`. False when Clerk couldn't
   * be reached and `email` fell back to the local row.
   */
  emailVerified: boolean;
  name: string | null;
  /** The person's role in `companyId`. Platform access is separate: {@link isPlatformAdmin}. */
  role: Role;
  /**
   * May use the platform portal: `users.isPlatformAdmin`, or a verified
   * `PLATFORM_ADMIN_EMAILS` address. Held alongside the company role, so
   * the same session can use Alfa and `/platform`.
   */
  isPlatformAdmin: boolean;
  /** Local users.id when known. */
  localUserId: string | null;
  /** Null until onboarding completes. */
  companyId: string | null;
  entityType: EntityType | null;
  /** The active company is a demo (`companies.is_demo`): outward actions are refused. */
  isDemo: boolean;
  /**
   * Set when a platform admin is looking at a company with its admin's
   * permission (src/lib/support/access.ts). The session is then that
   * company's, as an accountant, but read-only: see {@link allowed} and
   * {@link requireActionUser}.
   */
  support?: SupportView | null;
}

export interface CurrentUserOptions {
  /**
   * False to ignore any support view and return the person's own session.
   * Only for the platform portal, which acts as the platform admin, never
   * inside the company.
   */
  support?: boolean;
}

export type ActionAuth =
  | { ok: true; user: SessionUser }
  | { ok: false; error: string };

/**
 * Clerk Backend `currentUser()` makes a network call. A blip ("fetch failed")
 * must not 500 the page — signed-in identity still comes from `auth()`, and
 * email/name can fall back to the local `users` row.
 */
export async function safeCurrentUser(): Promise<ClerkUser> {
  try {
    return await currentUser();
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "clerk_current_user_failed",
        error: clerkErrorMessage(error),
      }),
    );
    return null;
  }
}

function clerkDisplayName(user: ClerkUser): string | null {
  if (!user) return null;
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
}

/**
 * Resolve the currently signed-in user. Identity comes from Clerk; role and
 * company come from the local `users` row. Clerk metadata is never used for
 * authorisation.
 */
export async function getCurrentUser(options: CurrentUserOptions = {}): Promise<SessionUser | null> {
  const { userId } = await auth();
  if (!userId) return null;

  const clerkUser = await safeCurrentUser();
  const clerkEmail = clerkUser?.primaryEmailAddress?.emailAddress ?? null;
  const emailVerified =
    clerkUser?.primaryEmailAddress?.verification?.status === "verified";
  const clerkName = clerkDisplayName(clerkUser);

  let role: Role = DEFAULT_ROLE;
  let platformFlag = false;
  let localUserId: string | null = null;
  let companyId: string | null = null;
  let entityType: EntityType | null = null;
  let isDemo = false;
  let localEmail: string | null = null;
  let localName: string | null = null;
  let support: SupportView | null = null;

  if (hasDatabaseClient()) {
    try {
      const local = await findLocalUser(userId);
      if (local) {
        role = local.role;
        platformFlag = local.isPlatformAdmin;
        localUserId = local.id;
        companyId = local.companyId;
        localEmail = local.email;
        localName = local.name;
        if (companyId) {
          const db = getDb();
          const [company] = await db
            .select({ entityType: companies.entityType, isDemo: companies.isDemo })
            .from(companies)
            .where(eq(companies.id, companyId))
            .limit(1);
          entityType = company?.entityType ?? null;
          isDemo = company?.isDemo ?? false;
        }
        // A platform admin with a live support view sees that company, read-only.
        if (
          options.support !== false &&
          resolvePlatformAdmin({
            isPlatformAdmin: local.isPlatformAdmin,
            email: clerkEmail ?? local.email,
          })
        ) {
          support = await resolveSupportView(userId);
          if (support) {
            role = "accountant";
            companyId = support.companyId;
            entityType = support.entityType;
            isDemo = support.isDemo;
            await recordSupportView(support, local.id);
          }
        }
      }
    } catch (error) {
      // Fail safe (no permissions), but make the outage visible: otherwise a
      // DB blip just looks like every user lost access.
      console.error(
        JSON.stringify({
          level: "error",
          msg: "auth.local_user_lookup_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      role = DEFAULT_ROLE;
      platformFlag = false;
      support = null;
      companyId = null;
    }
  }

  const email = clerkEmail ?? localEmail;

  return {
    userId,
    email,
    emailVerified,
    name: clerkName ?? localName,
    role,
    isPlatformAdmin: resolvePlatformAdmin({ isPlatformAdmin: platformFlag, email }),
    localUserId,
    companyId,
    entityType,
    isDemo,
    support,
  };
}

/** Require an authenticated session, redirecting to sign-in otherwise. */
export async function requireUser(options: CurrentUserOptions = {}): Promise<SessionUser> {
  const user = await getCurrentUser(options);
  if (!user) redirect("/sign-in");
  return user;
}

/**
 * Whether this user may use a permission here: their role allows it, it
 * isn't one a demo company refuses (DEMO_BLOCKED_PERMISSIONS), and in a
 * support view it is one of SUPPORT_VIEW_PERMISSIONS. Pages and actions both
 * go through this, so neither shows a button it refuses.
 */
export function allowed(
  user: Pick<SessionUser, "role" | "isDemo" | "support"> | null,
  permission: Permission,
): boolean {
  if (!user || !can(user.role, permission)) return false;
  if (user.support && !SUPPORT_VIEW_PERMISSIONS.has(permission)) return false;
  return !(user.isDemo && DEMO_BLOCKED_PERMISSIONS.has(permission));
}

export async function hasPermission(permission: Permission): Promise<boolean> {
  return allowed(await getCurrentUser(), permission);
}

/**
 * Enforce a permission for the current user. Redirects unauthenticated users
 * to sign-in and throws for authenticated-but-unauthorised users (surface as a
 * 403 in route handlers).
 */
export async function requirePermission(permission: Permission): Promise<SessionUser> {
  const user = await requireUser();
  if (!allowed(user, permission)) {
    throw new ForbiddenError(permission);
  }
  return user;
}

/**
 * Shown when an action arrives without a valid session. Usually the browser
 * sent an expired session token (a background tab can miss Clerk's renewal);
 * Clerk renews it moments later, so trying again works.
 */
export const SESSION_EXPIRED_ERROR =
  "Your session timed out. Try again. If this keeps happening, reload the page and sign in.";

/**
 * Server-action guard for a signed-in user. Returns a failure instead of
 * redirecting to sign-in: a redirect unmounts the form and loses what the
 * user typed, when all they need is to try again.
 *
 * Refuses a support view outright: support is read-only, and every server
 * action that changes, sends or exports anything comes through here (or
 * {@link requireActionPermission}, which calls it), so none is missed.
 */
export async function requireActionUser(options: CurrentUserOptions = {}): Promise<ActionAuth> {
  const user = await getCurrentUser(options);
  if (!user) return { ok: false, error: SESSION_EXPIRED_ERROR };
  if (user.support) return { ok: false, error: SUPPORT_READ_ONLY_ERROR };
  return { ok: true, user };
}

/**
 * Server-action guard: same checks as {@link requirePermission}, but returns
 * a failure object instead of redirecting or throwing, so the form keeps its
 * input and shows the message.
 */
export async function requireActionPermission(
  permission: Permission,
): Promise<ActionAuth> {
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!can(user.role, permission)) {
    return { ok: false, error: "You do not have permission to do that." };
  }
  if (!allowed(user, permission)) {
    return { ok: false, error: DEMO_REFUSAL };
  }
  return { ok: true, user };
}

/**
 * Page-level guard: require a permission, redirecting unauthorised users back
 * to the dashboard (friendlier than a thrown error for navigations).
 */
export async function guardPage(permission: Permission): Promise<SessionUser> {
  const user = await requireUser();
  if (!allowed(user, permission)) redirect("/dashboard");
  return user;
}

/** Page guard that also requires a completed company (fail closed). */
export async function guardTenantPage(
  permission: Permission,
): Promise<
  SessionUser & {
    companyId: string;
    entityType: NonNullable<SessionUser["entityType"]>;
    /**
     * Whether this user may use a permission here, through {@link allowed}.
     * Pages use this rather than `can(role, …)`, so a support view or a demo
     * company never shows a link or button the server would refuse.
     */
    allows: (permission: Permission) => boolean;
  }
> {
  const user = await guardPage(permission);
  if (!user.companyId || !user.entityType) {
    if (user.isPlatformAdmin) redirect("/platform");
    redirect("/onboarding");
  }
  return {
    ...user,
    companyId: user.companyId,
    entityType: user.entityType,
    allows: (p) => allowed(user, p),
  };
}

export class ForbiddenError extends Error {
  constructor(permission: Permission | string) {
    super(
      typeof permission === "string" && !permission.includes(":")
        ? permission
        : `Forbidden: missing permission "${permission}"`,
    );
    this.name = "ForbiddenError";
  }
}
