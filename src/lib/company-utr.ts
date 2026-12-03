import "server-only";
import { needsReseal, open, SecretBoxError, seal, secretBoxConfigured } from "@/lib/crypto/secret-box";

/**
 * `companies.utr`, the company's or sole trader's Unique Taxpayer Reference,
 * is sealed with src/lib/crypto/secret-box.ts like the National Insurance
 * number. Write it only through {@link sealUtr} and read it through
 * {@link openUtr}. `getCompany` in src/lib/tenant.ts opens it, so a `Company`
 * from there holds it in the clear; a row read straight from the table holds
 * it sealed.
 */

const SEALED_PREFIX = "v1.";

/** Whether a stored value is sealed, rather than a UTR stored before sealing began. */
export function isSealedUtr(stored: string): boolean {
  return stored.startsWith(SEALED_PREFIX);
}

export const UTR_NOT_CONFIGURED_ERROR =
  "Alfa can't store a UTR until encryption is set up on this server.";

/** Seal a UTR for `companies.utr`. Null stays null. Throws if no key is set: check {@link canStoreUtr} first. */
export function sealUtr(utr: string | null | undefined): string | null {
  const value = utr?.trim();
  if (!value) return null;
  return seal(value);
}

/** Whether a UTR can be stored now: a blank one always can, any other needs a key. */
export function canStoreUtr(utr: string | null | undefined): boolean {
  return !utr?.trim() || secretBoxConfigured();
}

/**
 * The UTR in `companies.utr`, opened. A value stored before sealing began is
 * returned as it is. Null when there is none, or when it can't be opened (its
 * key is gone), which reads the same as not added, so it is entered again.
 */
export function openUtr(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!isSealedUtr(stored)) return stored;
  try {
    return open(stored);
  } catch (e) {
    if (e instanceof SecretBoxError) return null;
    throw e;
  }
}

/** Whether a stored UTR is in the clear, or sealed with an older key, so it should be sealed again. */
export function utrNeedsSealing(stored: string): boolean {
  return !isSealedUtr(stored) || needsReseal(stored);
}
