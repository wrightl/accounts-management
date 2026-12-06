"use server";

import { revalidatePath } from "next/cache";
import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { calendarFeedUrl, createCalendarFeed, revokeCalendarFeed } from "@/lib/calendar/feeds";
import { ensureLocalUser } from "@/lib/users";
import type { ActionResult } from "@/actions/result";

/**
 * Make this person's calendar link, or a new one in place of the old, which
 * stops working at once. The link is returned this once.
 */
export async function createCalendarLink(): Promise<ActionResult & { url?: string }> {
  const authz = await requireActionPermission("filing:read");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };
  const userId = user.localUserId ?? (await ensureLocalUser(user));
  const token = await createCalendarFeed(user.companyId, userId);
  await writeAudit({
    companyId: user.companyId,
    actorUserId: userId,
    action: "calendar_feed.created",
    entityType: "calendar_feed",
    entityId: userId,
  });
  revalidatePath("/settings/notifications");
  return { ok: true, id: userId, url: calendarFeedUrl(token) };
}

/** Stop this person's calendar link without making a new one. */
export async function stopCalendarLink(): Promise<ActionResult> {
  const authz = await requireActionPermission("filing:read");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };
  const userId = user.localUserId ?? (await ensureLocalUser(user));
  await revokeCalendarFeed(user.companyId, userId);
  await writeAudit({
    companyId: user.companyId,
    actorUserId: userId,
    action: "calendar_feed.stopped",
    entityType: "calendar_feed",
    entityId: userId,
  });
  revalidatePath("/settings/notifications");
  return { ok: true, id: userId };
}
