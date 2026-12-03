import "server-only";
import { eq } from "drizzle-orm";
import { clerkClient } from "@clerk/nextjs/server";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { clerkErrorMessage } from "@/lib/clerk-invite";
import type { ActionResult } from "@/actions/result";

/** A full name as Clerk's first and last name: the first word, then the rest. */
export function splitName(name: string | null | undefined): { firstName?: string; lastName?: string } {
  const trimmed = name?.trim();
  if (!trimmed) return {};
  const parts = trimmed.split(/\s+/);
  const firstName = parts[0];
  const lastName = parts.slice(1).join(" ") || undefined;
  return { firstName, lastName };
}

/**
 * Set a person's own name, in Clerk as well as locally: `ensureLocalUser`
 * keeps a non-empty Clerk name over the local one, so changing only the
 * local row would be undone at their next sign-in.
 */
export async function setOwnName(localUserId: string, name: string | null): Promise<ActionResult> {
  const db = getDb();
  const [target] = await db
    .select({ clerkUserId: users.clerkUserId, name: users.name })
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  if (!target) return { ok: false, error: "User not found" };
  if (name === target.name) return { ok: true, id: localUserId };

  if (target.clerkUserId) {
    try {
      const client = await clerkClient();
      await client.users.updateUser(target.clerkUserId, splitName(name));
    } catch (err) {
      return { ok: false, error: clerkErrorMessage(err) };
    }
  }

  await db.update(users).set({ name }).where(eq(users.id, localUserId));
  return { ok: true, id: localUserId };
}
