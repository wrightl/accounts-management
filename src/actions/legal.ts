"use server";

import { redirect } from "next/navigation";
import { requireActionUser } from "@/lib/auth";
import { ensureLocalUser, recordTermsAcceptance } from "@/lib/users";
import { TERMS_NOT_TICKED_ERROR, safeNextPath } from "@/lib/terms";
import type { ActionResult } from "@/actions/result";

/** Record that the signed-in person agreed to the current Terms and Privacy Notice, then carry on. */
export async function acceptTerms(formData: FormData): Promise<ActionResult> {
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  // `required` on the box is only a hint: the agreement is recorded only if it was ticked.
  if (formData.get("agree") !== "on") {
    return { ok: false, error: TERMS_NOT_TICKED_ERROR, fieldErrors: { agree: TERMS_NOT_TICKED_ERROR } };
  }
  await ensureLocalUser(authz.user);
  await recordTermsAcceptance(authz.user.userId);
  redirect(safeNextPath(formData.get("next")));
}
