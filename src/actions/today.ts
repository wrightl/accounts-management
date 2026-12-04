"use server";

import { revalidatePath } from "next/cache";
import { requireActionPermission } from "@/lib/auth";
import { ensureLocalUser } from "@/lib/users";
import { snoozeTodayItem } from "@/lib/today/queries";
import { TODAY_KEY_PATTERN } from "@/lib/today/rank";
import type { ActionResult } from "@/actions/result";

/**
 * "Not now" on a Today item: hides it for this person until tomorrow. It's a
 * personal choice, like the menu, so anyone who can see the Overview can make
 * it, even in a read-only company.
 */
export async function snoozeTodayItemAction(itemKey: unknown): Promise<ActionResult> {
  if (typeof itemKey !== "string" || !TODAY_KEY_PATTERN.test(itemKey)) {
    return { ok: false, error: "We don't know that item." };
  }
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };
  const localUserId = await ensureLocalUser(user);
  await snoozeTodayItem(user.companyId, localUserId, itemKey);
  revalidatePath("/dashboard");
  return { ok: true };
}
