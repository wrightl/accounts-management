import { and, eq, isNotNull } from "drizzle-orm";
import { companies } from "@/db/schema";
import { sealUtr, openUtr, utrNeedsSealing } from "@/lib/company-utr";
import { secretBoxConfigured } from "@/lib/crypto/secret-box";
import type { DataMigration } from "./types";

/**
 * Seal every UTR stored in the clear, and seal again any sealed with an
 * older key. Safe to run twice: a value already sealed with the current key
 * is left alone.
 *
 * Without SECRET_BOX_KEY nothing can be sealed. In production that fails the
 * deploy, so UTRs are never left in the clear by mistake: once recorded as
 * applied this migration doesn't run again, even after a key is added.
 * Elsewhere (local dev, CI, previews) the UTRs stay readable as they are and
 * are sealed when next saved.
 */

/**
 * Whether this run is a production deploy: Vercel Production, or any host
 * outside Vercel running with NODE_ENV=production. Vercel Preview builds also
 * set NODE_ENV=production, so on Vercel only VERCEL_ENV decides.
 */
export function isProductionDeploy(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.VERCEL_ENV) return env.VERCEL_ENV === "production";
  return env.NODE_ENV === "production";
}
export const migration: DataMigration = {
  id: "0007_seal_company_utrs",
  async up(ctx) {
    const rows = await ctx.db
      .select({ id: companies.id, utr: companies.utr })
      .from(companies)
      .where(isNotNull(companies.utr));
    const pending = rows.filter((row) => row.utr && utrNeedsSealing(row.utr));
    if (pending.length === 0) return;

    if (!secretBoxConfigured()) {
      if (isProductionDeploy()) {
        throw new Error(`SECRET_BOX_KEY is not set, so ${pending.length} UTRs can't be sealed`);
      }
      return;
    }

    for (const row of pending) {
      const utr = openUtr(row.utr);
      // Sealed with a key that is gone: leave it, in case the key comes back.
      if (!utr) continue;
      await ctx.db
        .update(companies)
        .set({ utr: sealUtr(utr) })
        // Only if it hasn't changed since it was read, so a UTR saved meanwhile is kept.
        .where(and(eq(companies.id, row.id), eq(companies.utr, row.utr!)));
    }
  },
};
