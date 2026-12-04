import "server-only";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import {
  UI_PREFS_COOKIE,
  parseUiPrefs,
  serializeUiPrefsCookie,
  type UiPrefs,
} from "@/lib/ui-prefs";

/** This person's saved display settings, with defaults for anything missing. */
export async function getOwnUiPrefs(localUserId: string): Promise<UiPrefs> {
  const [row] = await getDb()
    .select({ uiPrefs: users.uiPrefs })
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  return parseUiPrefs(row?.uiPrefs);
}

/**
 * Change some display settings and keep the rest. Settings live on two pages
 * (Profile, and Settings → Menu and view), so each saves only its own.
 * Also sets the cookie, so the next page already shows the change.
 */
export async function saveOwnUiPrefs(
  localUserId: string,
  patch: Partial<UiPrefs>,
): Promise<UiPrefs> {
  const prefs = parseUiPrefs({ ...(await getOwnUiPrefs(localUserId)), ...patch });
  await getDb().update(users).set({ uiPrefs: prefs }).where(eq(users.id, localUserId));
  (await cookies()).set(UI_PREFS_COOKIE, serializeUiPrefsCookie(prefs), {
    path: "/",
    maxAge: 31536000,
    sameSite: "lax",
    httpOnly: false,
  });
  return prefs;
}
