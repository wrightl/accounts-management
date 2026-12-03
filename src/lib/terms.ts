import { redirect } from "next/navigation";
import { resolvePlatformAdmin } from "@/lib/bootstrap";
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
 * Platform operators run the service rather than use it, so the gate leaves
 * them alone, in a support view of a company too (its role there is accountant).
 */
export function termsGateApplies(session: {
  role?: string | null;
  email: string | null | undefined;
  support?: unknown;
}): boolean {
  if (session.support) return false;
  return !resolvePlatformAdmin({ role: session.role, email: session.email });
}

/**
 * Send the person to /accept-terms unless they have agreed to the current version.
 * Call it once the local user row has been read.
 */
export function requireCurrentTerms(
  session: Parameters<typeof termsGateApplies>[0],
  local: TermsHolder,
  next: string,
): void {
  if (!termsGateApplies(session) || hasAcceptedCurrentTerms(local)) return;
  redirect(`/accept-terms?next=${encodeURIComponent(safeNextPath(next))}`);
}
