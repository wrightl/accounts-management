"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import { requireActionPermission, requireActionUser } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { isPlatformAdmin } from "@/lib/platform";
import { ensureLocalUser } from "@/lib/users";
import { secretBoxConfigured } from "@/lib/crypto/secret-box";
import {
  getActiveSupportGrant,
  grantSupportAccess,
  isSupportDuration,
  revokeSupportAccess,
  sealSupportCookie,
  openSupportCookie,
  SUPPORT_ACTIONS,
  SUPPORT_COOKIE,
  SUPPORT_COOKIE_OPTIONS,
} from "@/lib/support/access";
import type { ActionResult } from "@/actions/result";

const SECURITY_PATH = "/settings/security";

/**
 * A company admin lets Alfa support see the books for 24 hours or 7 days.
 * Not through `mutate`: a suspended company, or one on a read-only plan, may
 * need support most of all.
 */
export async function grantSupportAccessAction(formData: FormData): Promise<ActionResult> {
  const authz = await requireActionPermission("support:grant");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };

  const duration = formData.get("duration");
  if (!isSupportDuration(duration)) {
    const error = "Choose how long support can see your books.";
    return { ok: false, error, fieldErrors: { duration: error } };
  }
  const reason = String(formData.get("reason") ?? "").slice(0, 500);

  const actorUserId = await ensureLocalUser(user);
  const grant = await grantSupportAccess({ companyId: user.companyId, actorUserId, duration, reason });
  revalidatePath(SECURITY_PATH);
  return { ok: true, id: grant.id };
}

/** A company admin ends support's access now. */
export async function revokeSupportAccessAction(): Promise<ActionResult> {
  const authz = await requireActionPermission("support:grant");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };

  const actorUserId = await ensureLocalUser(user);
  await revokeSupportAccess({ companyId: user.companyId, actorUserId });
  revalidatePath(SECURITY_PATH);
  return { ok: true };
}

/**
 * A platform admin opens a company the company's admin has let support see.
 * Acts as the platform admin (never inside a support view), checks the grant
 * is live, and sets the cookie getCurrentUser reads.
 */
export async function openSupportView(companyId: string): Promise<ActionResult> {
  const authz = await requireActionUser({ support: false });
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!isPlatformAdmin(user)) return { ok: false, error: "You do not have platform admin access." };
  if (!secretBoxConfigured()) {
    return { ok: false, error: "Support views need SECRET_BOX_KEY set on this server." };
  }

  const grant = await getActiveSupportGrant(companyId);
  if (!grant) {
    return { ok: false, error: "This company hasn't given support access, or it has ended." };
  }

  const localUserId = await ensureLocalUser(user);
  (await cookies()).set(
    SUPPORT_COOKIE,
    sealSupportCookie({ grantId: grant.id, companyId, clerkUserId: user.userId }),
    SUPPORT_COOKIE_OPTIONS,
  );
  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: SUPPORT_ACTIONS.opened,
    entityType: "support_access_grant",
    entityId: grant.id,
  });
  return { ok: true, id: grant.id };
}

/**
 * Leave a support view. Needs no permission: it only removes the cookie. Says
 * where to go next: back to the company in the platform portal.
 */
export async function exitSupportView(): Promise<{ href: string }> {
  const jar = await cookies();
  const raw = jar.get(SUPPORT_COOKIE)?.value;
  jar.delete(SUPPORT_COOKIE);
  const { userId } = await auth();
  const ref = userId ? openSupportCookie(raw, userId) : null;
  return { href: ref ? `/platform/companies/${ref.companyId}` : "/platform" };
}
