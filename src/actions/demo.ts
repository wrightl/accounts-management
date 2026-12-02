"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/result";
import { requireActionPermission } from "@/lib/auth";
import { NotDemoCompanyError, resetDemoCompany } from "@/lib/demo/reset";
import { ensureLocalUser } from "@/lib/users";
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
