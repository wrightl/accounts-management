"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companyMemberships, dataOnboarding } from "@/db/schema";
import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { ensureLocalUser } from "@/lib/users";
import { expireGettingStarted, setGettingStartedHidden } from "@/lib/getting-started/queries";
import type { ActionResult } from "@/actions/result";

/**
 * Getting started is personal, like the menu: anyone who can see it can hide
 * it for themselves, even when the company is read-only.
 */
async function personalContext() {
  const authz = await requireActionPermission("workspace:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) return { ok: false as const, error: "Complete onboarding first." };
  const localUserId = await ensureLocalUser(authz.user);
  return { ok: true as const, companyId: authz.user.companyId, localUserId };
}

/** "I'm comfortable with Alfa": hide Getting started and its menu item for this person. */
export async function hideGettingStarted(): Promise<ActionResult> {
  const ctx = await personalContext();
  if (!ctx.ok) return ctx;
  await setGettingStartedHidden(ctx.localUserId, ctx.companyId, true);
  await writeAudit({
    companyId: ctx.companyId,
    actorUserId: ctx.localUserId,
    action: "user.getting_started.hide",
    entityType: "user",
    entityId: ctx.localUserId,
  });
  revalidatePath("/", "layout");
  return { ok: true, id: ctx.localUserId };
}

/**
 * Settings → "Bring back Getting started". A history checklist that was put
 * away for the whole company opens again too, so there is something to show.
 */
export async function showGettingStarted(): Promise<ActionResult> {
  const authz = await requireActionPermission("accounts:write");
  if (!authz.ok) return authz;
  const ctx = await personalContext();
  if (!ctx.ok) return ctx;
  // Both or neither: un-hidden with the checklist still put away would leave nothing to show.
  await getDb().transaction(async (tx) => {
    await tx
      .update(companyMemberships)
      .set({ gettingStartedHiddenAt: null })
      .where(
        and(
          eq(companyMemberships.userId, ctx.localUserId),
          eq(companyMemberships.companyId, ctx.companyId),
        ),
      );
    // Only a checklist put away for the company reopens, checked in the same statement. An
    // active, paused or finished one keeps its state, and one never started stays unstarted.
    await tx
      .update(dataOnboarding)
      .set({ status: "active", pausedAt: null, completedAt: null, updatedAt: new Date() })
      .where(
        and(eq(dataOnboarding.companyId, ctx.companyId), eq(dataOnboarding.status, "dismissed")),
      );
  });
  expireGettingStarted(ctx.companyId);
  await writeAudit({
    companyId: ctx.companyId,
    actorUserId: ctx.localUserId,
    action: "user.getting_started.show",
    entityType: "user",
    entityId: ctx.localUserId,
  });
  revalidatePath("/", "layout");
  return { ok: true, id: ctx.localUserId };
}
