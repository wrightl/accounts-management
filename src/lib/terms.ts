import { redirect } from "next/navigation";
import { LEGAL_TERMS_VERSION } from "@/lib/legal";

/** Where the terms gate sends people once they have agreed, unless told otherwise. */
export const DEFAULT_TERMS_NEXT = "/onboarding";

/** Audit action written each time someone agrees, so earlier agreements are kept after a version bump. */
export const TERMS_ACCEPTED_ACTION = "terms.accepted";

export const TERMS_NOT_TICKED_ERROR =
  "Tick the box to agree to the Terms of Service and Privacy Notice before you continue.";

/** Refusal for actions that need the current terms agreed first. */
export const TERMS_NOT_ACCEPTED_ERROR =
  "Agree to the Terms of Service and Privacy Notice before you continue.";

type TermsHolder = { termsAcceptedVersion: string | null } | null | undefined;

/** Whether the person has agreed to the current Terms and Privacy Notice. */
export function hasAcceptedCurrentTerms(local: TermsHolder): boolean {
  return local?.termsAcceptedVersion === LEGAL_TERMS_VERSION;
}

/**
 * A path inside the app to go on to after the gate. Anything that could leave the site
 * (`//host`, `/\host`, a full URL) falls back, so the gate can't be used as an open redirect.
 */
export function safeNextPath(raw: unknown, fallback = DEFAULT_TERMS_NEXT): string {
  if (typeof raw !== "string") return fallback;
  if (!raw.startsWith("/")) return fallback;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(raw)) return fallback;
  return raw;
}

/**
 * Whether the person must have agreed to the current terms to be here.
 * Anyone using a company does, platform operators included. A platform
 * operator with no company runs the service rather than uses it, so the gate
 * leaves them alone, and so does a support view (that is the operator, not
 * the customer). Setting up a company always needs them: see
 * `requireCurrentTerms`'s `settingUpCompany`.
 */
export function termsGateApplies(session: {
  isPlatformAdmin?: boolean | null;
  companyId?: string | null;
  support?: unknown;
}): boolean {
  if (session.support) return false;
  return !(session.isPlatformAdmin === true && !session.companyId);
}

/**
 * Send the person to /accept-terms unless they have agreed to the current version.
 * Call it once the local user row has been read.
 */
export function requireCurrentTerms(
  session: Parameters<typeof termsGateApplies>[0],
  local: TermsHolder,
  next: string,
  options: {
    /** Onboarding: about to become a customer, so the gate applies to anyone. */
    settingUpCompany?: boolean;
  } = {},
): void {
  if (hasAcceptedCurrentTerms(local)) return;
  if (!options.settingUpCompany && !termsGateApplies(session)) return;
  redirect(`/accept-terms?next=${encodeURIComponent(safeNextPath(next))}`);
}
