import "server-only";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  ForbiddenError,
  getCurrentUser,
  requireActionUser,
  requireUser,
  type SessionUser,
} from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { resolvePlatformAdmin } from "@/lib/bootstrap";
import { ensureLocalUser } from "@/lib/users";
import type { ActionResult } from "@/actions/result";
import type { MutateAudit } from "@/lib/mutate";

export type PlatformMutateContext = {
  session: SessionUser;
  localUserId: string;
};

/** Whether the session is a platform operator (`platform_admin` role or env email). */
export function isPlatformAdmin(session: SessionUser | null | undefined): boolean {
  if (!session) return false;
  return resolvePlatformAdmin({
    role: session.role,
    email: session.email,
  });
}

/**
 * The platform portal acts as the platform admin, never inside a company, so
 * it ignores any support view (src/lib/support/access.ts) the admin has open.
 */
const OWN_SESSION = { support: false } as const;

/** Require platform admin; redirect non-admins to the tenant dashboard. */
export async function requirePlatformAdmin(): Promise<SessionUser> {
  const user = await requireUser(OWN_SESSION);
  if (!isPlatformAdmin(user)) {
    redirect("/dashboard");
  }
  return user;
}

/** Soft check for layouts that need a boolean without redirecting. */
export async function getPlatformAdminOrNull(): Promise<SessionUser | null> {
  const user = await getCurrentUser(OWN_SESSION);
  if (!user || !isPlatformAdmin(user)) return null;
  return user;
}

/**
 * Authz + local user + audit + revalidation for platform portal actions.
 * No tenant scope — callers pass companyId explicitly when needed.
 */
type PlatformAudit = MutateAudit & { companyId?: string | null };

export async function platformMutate(
  run: (ctx: PlatformMutateContext) => Promise<ActionResult>,
  after?: {
    /** Pass a function when fields (e.g. companyId) are only known after `run`. */
    audit?: PlatformAudit | (() => PlatformAudit);
    paths?: string[];
  },
): Promise<ActionResult> {
  const authz = await requireActionUser(OWN_SESSION);
  if (!authz.ok) return authz;
  const session = authz.user;
  if (!isPlatformAdmin(session)) {
    return { ok: false, error: "You do not have platform admin access." };
  }
  const localUserId = await ensureLocalUser(session);
  const result = await run({ session, localUserId });
  if (!result.ok) return result;
  const audit = typeof after?.audit === "function" ? after.audit() : after?.audit;
  if (audit) {
    await writeAudit({
      companyId: audit.companyId ?? null,
      actorUserId: localUserId,
      action: audit.action,
      entityType: audit.entityType,
      entityId: audit.entityId ?? result.id ?? "",
      meta: audit.meta,
    });
  }
  for (const path of after?.paths ?? []) {
    revalidatePath(path);
  }
  return result;
}

/** Throw if the caller is not a platform admin (for non-action helpers). */
export async function assertPlatformAdmin(): Promise<SessionUser> {
  const user = await requireUser(OWN_SESSION);
  if (!isPlatformAdmin(user)) {
    throw new ForbiddenError("platform admin required");
  }
  return user;
}
