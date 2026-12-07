import { eq, sql } from "drizzle-orm";
import { platformAdminEmails } from "@/lib/bootstrap";
import type { Database } from "@/db";
import { users } from "./schema";

export interface SeedResult {
  inserted: string[];
  updated: string[];
  skipped: string[];
}

/**
 * Idempotent platform-admin upsert. Inserts a `users` row for each email, or
 * sets `isPlatformAdmin` on an existing row. An existing user keeps their
 * company and memberships: platform access sits alongside them.
 * Used by install-time data migrations and tests — not a CLI seed entrypoint.
 */
export async function seedPlatformAdmins(
  db: Database,
  emails: string[] = platformAdminEmails(),
): Promise<SeedResult> {
  const result: SeedResult = { inserted: [], updated: [], skipped: [] };

  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (!email) continue;

    const [existing] = await db
      .select({
        id: users.id,
        isPlatformAdmin: users.isPlatformAdmin,
      })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);

    if (!existing) {
      await db.insert(users).values({
        email,
        isPlatformAdmin: true,
        companyId: null,
      });
      result.inserted.push(email);
      continue;
    }

    if (!existing.isPlatformAdmin) {
      await db
        .update(users)
        .set({ isPlatformAdmin: true })
        .where(eq(users.id, existing.id));
      result.updated.push(email);
      continue;
    }

    result.skipped.push(email);
  }

  return result;
}
