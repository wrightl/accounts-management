"use server";

import { redirect } from "next/navigation";
import { requireActionUser } from "@/lib/auth";
import { ensureLocalUser, recordTermsAcceptance } from "@/lib/users";
import { writeAudit } from "@/lib/audit";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";
import { TERMS_ACCEPTED_ACTION, TERMS_NOT_TICKED_ERROR, safeNextPath } from "@/lib/terms";
import type { ActionResult } from "@/actions/result";

/** Record that the signed-in person agreed to the current Terms and Privacy Notice, then carry on. */
export async function acceptTerms(formData: FormData): Promise<ActionResult> {
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  // `required` on the box is only a hint: the agreement is recorded only if it was ticked.
  if (formData.get("agree") !== "on") {
    return { ok: false, error: TERMS_NOT_TICKED_ERROR, fieldErrors: { agree: TERMS_NOT_TICKED_ERROR } };
  }
  const localUserId = await ensureLocalUser(authz.user);
  // The user row holds only the latest agreement; the audit log keeps every one. The audit row
  // goes first: if either write fails, the user row still says "not agreed" and they try again.
  await writeAudit({
    companyId: null,
    actorUserId: localUserId,
    action: TERMS_ACCEPTED_ACTION,
    entityType: "user",
    entityId: localUserId,
    meta: { version: LEGAL_TERMS_VERSION },
  });
  await recordTermsAcceptance(authz.user.userId);
  redirect(safeNextPath(formData.get("next")));
}
