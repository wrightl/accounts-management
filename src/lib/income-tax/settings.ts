import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, hmrcConnections, itsaBusinesses, itsaObligations } from "@/db/schema";
import { needsReseal, open, seal, SecretBoxError, secretBoxConfigured } from "@/lib/crypto/secret-box";
import { isValidNino, mtdThreshold, normaliseNino, poundsInputToPence } from "@/lib/income-tax/mtd";

/** Seal a National Insurance number for `companies.nino`; it is never stored in the clear. */
export function sealNino(nino: string): string {
  return seal(normaliseNino(nino));
}

/**
 * The number in `companies.nino`, opened. Null when there is none, or when it
 * can't be opened (its key is gone), which reads the same as not added, so the
 * owner enters it again.
 */
export function openNino(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  try {
    return open(sealed);
  } catch (e) {
    if (e instanceof SecretBoxError) return null;
    throw e;
  }
}

/** Whether a stored number was sealed with an older key, so the next write should seal it again. */
export function ninoNeedsReseal(sealed: string): boolean {
  return needsReseal(sealed);
}

export interface IncomeTaxSettings {
  entityType: string;
  /** Opened; null when not added. */
  nino: string | null;
  itsaQualifyingIncome: Record<string, number> | null;
}

export async function getIncomeTaxSettings(companyId: string): Promise<IncomeTaxSettings> {
  const [row] = await getDb()
    .select({
      entityType: companies.entityType,
      nino: companies.nino,
      itsaQualifyingIncome: companies.itsaQualifyingIncome,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!row) throw new Error("Company not found");
  return { ...row, nino: openNino(row.nino) };
}

export type SaveResult = { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Store the owner's National Insurance number, or clear it. When it changes,
 * what HMRC said for the old number is forgotten, so nothing shows against
 * the wrong person until the next check with HMRC.
 */
export async function saveNino(companyId: string, value: string): Promise<SaveResult & { changed?: boolean }> {
  const nino = value.trim() ? normaliseNino(value) : null;
  if (nino && !isValidNino(nino)) {
    const error = "Enter a National Insurance number like AB 12 34 56 C.";
    return { ok: false, error, fieldErrors: { nino: error } };
  }
  if (nino && !secretBoxConfigured()) {
    return { ok: false, error: "Alfa can't store a National Insurance number until HMRC is set up on this server." };
  }
  const db = getDb();
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ nino: companies.nino })
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1)
      .for("update");
    if (openNino(current?.nino) === nino) return { ok: true, changed: false };
    await tx
      .update(companies)
      .set({ nino: nino ? sealNino(nino) : null })
      .where(eq(companies.id, companyId));
    await tx.delete(itsaBusinesses).where(eq(itsaBusinesses.companyId, companyId));
    await tx.delete(itsaObligations).where(eq(itsaObligations.companyId, companyId));
    // Every environment: the old number's data is gone from all of them.
    await tx
      .update(hmrcConnections)
      .set({ itsaSyncedAt: null })
      .where(and(eq(hmrcConnections.companyId, companyId), isNull(hmrcConnections.revokedAt)));
    return { ok: true, changed: true };
  });
}

/**
 * Store the qualifying income the owner gave for the in-scope check, by tax
 * year. A blank year is left out.
 */
export async function saveQualifyingIncome(companyId: string, values: Record<string, string>): Promise<SaveResult> {
  const income: Record<string, number> = {};
  const fieldErrors: Record<string, string> = {};
  for (const [year, raw] of Object.entries(values)) {
    if (!/^\d{4}-\d{2}$/.test(year) || !mtdThreshold(year)) continue;
    if (!raw.trim()) continue;
    const pence = poundsInputToPence(raw);
    if (pence === null) fieldErrors[year] = "Enter an amount in pounds, like 32,500.";
    else income[year] = pence;
  }
  if (Object.keys(fieldErrors).length) {
    return { ok: false, error: "Check the amounts.", fieldErrors };
  }
  await getDb()
    .update(companies)
    .set({ itsaQualifyingIncome: Object.keys(income).length ? income : null })
    .where(eq(companies.id, companyId));
  return { ok: true };
}
