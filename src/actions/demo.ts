"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import type { ActionResult } from "@/actions/result";
import { redirect } from "next/navigation";
import { writeAudit } from "@/lib/audit";
import { requireActionPermission, requireActionUser } from "@/lib/auth";
import { DEMO_COPY_CREATED_ACTION, createDemoCopy, openDemoCopy } from "@/lib/demo/copy";
import { isPlatformAdmin } from "@/lib/platform";
import { DEMO_INTENT_COOKIE } from "@/lib/demo/intent";
import { NotDemoCompanyError, resetDemoCompany } from "@/lib/demo/reset";
import { ensureLocalUser, findLocalUser } from "@/lib/users";
import { TERMS_NOT_ACCEPTED_ERROR, hasAcceptedCurrentTerms } from "@/lib/terms";
import { setOwnName } from "@/lib/users/own-name";
import { parseProfileUpdateInput } from "@/lib/users/schema";
import { hitRateLimit } from "@/lib/rate-limit";

/**
 * Resets a demo company may run per hour from inside it. A reset rebuilds
 * three years of books and uploads every receipt again, so it's limited.
 */
const RESETS_PER_HOUR = 5;

/**
 * Rebuild the signed-in admin's demo company with fresh sample data ending
 * today, throwing away anything added while exploring it. Demo companies only.
 */
export async function resetCurrentDemoCompany(): Promise<ActionResult> {
  const authz = await requireActionPermission("settings:manage");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId || !user.isDemo) {
    return { ok: false, error: "Only a demo company can be reset." };
  }

  const { allowed } = await hitRateLimit(`demo-reset:${user.companyId}`, {
    limit: RESETS_PER_HOUR,
    windowSeconds: 60 * 60,
  });
  if (!allowed) {
    return { ok: false, error: "The demo has been reset several times this hour. Try again later." };
  }

  try {
    const actorUserId = await ensureLocalUser(user);
    await resetDemoCompany({ companyId: user.companyId, actorUserId });
  } catch (err) {
    if (err instanceof NotDemoCompanyError) return { ok: false, error: err.message };
    throw err;
  }
  revalidatePath("/", "layout");
  return { ok: true, id: user.companyId };
}

/**
 * Build the signed-in person's own copy of a demo business (or find the one
 * they have), open it and take them to its dashboard. Anyone signed in can,
 * except platform operators, who don't join companies.
 *
 * Someone who signed up without a name gives one here, so the demo shows
 * their name rather than their email wherever they act in it.
 */
export async function startDemoCopy(story: string, name?: string): Promise<ActionResult> {
  if (story !== "ltd" && story !== "sole_trader") return { ok: false, error: "Choose one of the demo businesses." };
  const parsed = parseProfileUpdateInput({ name: name || undefined });
  if (!parsed.ok) return { ok: false, error: parsed.error, fieldErrors: parsed.fieldErrors };
  const givenName = parsed.data.name ?? null;
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  if (isPlatformAdmin(authz.user) && !authz.user.companyId) {
    return { ok: false, error: "Use the shared demo from the platform portal, or set up your own company first." };
  }
  if (!givenName && !authz.user.name?.trim()) {
    return { ok: false, error: "Enter your name.", fieldErrors: { name: "Enter your name." } };
  }
  const localUserId = await ensureLocalUser(authz.user);
  // The demo page sends them to /accept-terms first; this stops the action being called around it.
  if (!hasAcceptedCurrentTerms(await findLocalUser(authz.user.userId))) {
    return { ok: false, error: TERMS_NOT_ACCEPTED_ERROR };
  }
  if (givenName) {
    const saved = await setOwnName(localUserId, givenName);
    if (!saved.ok) return saved;
  }
  const result = await createDemoCopy({ ownerUserId: localUserId, story });
  if (!result.ok) return result;
  await openDemoCopy(localUserId, result.companyId);
  if (result.created) {
    await writeAudit({
      // Not filed under the copy, whose audit trail goes when it's deleted: the
      // demo funnel counts these long after the copy itself has expired.
      companyId: null,
      actorUserId: localUserId,
      action: DEMO_COPY_CREATED_ACTION,
      entityType: "company",
      entityId: result.companyId,
      meta: { story },
    });
  }
  // They've found the demo, so onboarding no longer needs to send them back to it.
  (await cookies()).delete(DEMO_INTENT_COOKIE);
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

