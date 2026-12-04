import "server-only";
import { cache } from "react";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { getDb } from "@/db";
import { companies, supportAccessGrants, type EntityType } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { open, seal, SecretBoxError, secretBoxConfigured } from "@/lib/crypto/secret-box";

/**
 * Customer-approved, read-only support access.
 *
 * A company admin lets Alfa support see the books for 24 hours or 7 days
 * (Settings, Security). While that grant is live, a platform admin can open
 * the company from the platform portal. That sets {@link SUPPORT_COOKIE}, a
 * short-lived cookie sealed with the secret box that names the grant. On every
 * request `getCurrentUser` (src/lib/auth.ts) checks the grant again against
 * the database and, while it holds, gives the platform admin a session in that
 * company as an accountant, marked `support`. Such a session only gets
 * SUPPORT_VIEW_PERMISSIONS and every server action refuses it, so nothing can
 * be changed, sent or exported. Nothing is written to `users.companyId`.
 *
 * Every request in support mode is written to the company's audit log
 * (`support.view`, with the path), and the company's admins are told the first
 * time a grant is used.
 */

export const SUPPORT_COOKIE = "alfa_support_view";
/** How long one opening lasts before support opens the company again from the portal. */
export const SUPPORT_COOKIE_MAX_AGE_SECONDS = 60 * 60;

export const SUPPORT_DURATIONS = {
  "24h": { label: "24 hours", ms: 24 * 60 * 60 * 1000 },
  "7d": { label: "7 days", ms: 7 * 24 * 60 * 60 * 1000 },
} as const;
export type SupportDuration = keyof typeof SUPPORT_DURATIONS;

export function isSupportDuration(value: unknown): value is SupportDuration {
  return typeof value === "string" && Object.hasOwn(SUPPORT_DURATIONS, value);
}

export const SUPPORT_READ_ONLY_ERROR =
  "This is a read-only support view, so nothing was changed. Exit the support view to make changes.";

export const SUPPORT_ACTIONS = {
  granted: "support.granted",
  revoked: "support.revoked",
  opened: "support.opened",
  view: "support.view",
} as const;

/** A live support view: the grant it rests on and the company it opens. */
export interface SupportView {
  grantId: string;
  companyId: string;
  companyName: string;
  entityType: EntityType;
  isDemo: boolean;
  expiresAt: Date;
}

// --- Grants ------------------------------------------------------------------

/** The company's live grant, if any: not revoked and not expired. */
export async function getActiveSupportGrant(companyId: string, now: Date = new Date()) {
  const [row] = await getDb()
    .select()
    .from(supportAccessGrants)
    .where(
      and(
        eq(supportAccessGrants.companyId, companyId),
        isNull(supportAccessGrants.revokedAt),
        gt(supportAccessGrants.expiresAt, now),
      ),
    )
    .orderBy(desc(supportAccessGrants.expiresAt))
    .limit(1);
  return row ?? null;
}

/** Let support see the company's books for `duration`, replacing any live grant. */
export async function grantSupportAccess(params: {
  companyId: string;
  actorUserId: string;
  duration: SupportDuration;
  reason?: string | null;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const expiresAt = new Date(now.getTime() + SUPPORT_DURATIONS[params.duration].ms);
  const reason = params.reason?.trim() || null;
  const grant = await getDb().transaction(async (tx) => {
    await tx
      .update(supportAccessGrants)
      .set({ revokedAt: now })
      .where(
        and(
          eq(supportAccessGrants.companyId, params.companyId),
          isNull(supportAccessGrants.revokedAt),
          gt(supportAccessGrants.expiresAt, now),
        ),
      );
    const [row] = await tx
      .insert(supportAccessGrants)
      .values({
        companyId: params.companyId,
        grantedByUserId: params.actorUserId,
        reason,
        createdAt: now,
        expiresAt,
      })
      .returning();
    return row!;
  });
  await writeAudit({
    companyId: params.companyId,
    actorUserId: params.actorUserId,
    action: SUPPORT_ACTIONS.granted,
    entityType: "support_access_grant",
    entityId: grant.id,
    meta: { duration: params.duration, expiresAt: expiresAt.toISOString(), reason },
  });
  return grant;
}

/** End the company's live grant now. Returns whether there was one. */
export async function revokeSupportAccess(params: {
  companyId: string;
  actorUserId: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const revoked = await getDb()
    .update(supportAccessGrants)
    .set({ revokedAt: now })
    .where(
      and(
        eq(supportAccessGrants.companyId, params.companyId),
        isNull(supportAccessGrants.revokedAt),
        gt(supportAccessGrants.expiresAt, now),
      ),
    )
    .returning({ id: supportAccessGrants.id });
  for (const { id } of revoked) {
    await writeAudit({
      companyId: params.companyId,
      actorUserId: params.actorUserId,
      action: SUPPORT_ACTIONS.revoked,
      entityType: "support_access_grant",
      entityId: id,
    });
  }
  return revoked.length > 0;
}

// --- The cookie --------------------------------------------------------------

interface SupportCookie {
  /** Grant id. */
  g: string;
  /** Company id: the grant is looked up by both. */
  c: string;
  /** Clerk user id of the platform admin who opened it. */
  u: string;
  /** Expiry, epoch ms. */
  e: number;
}

export function sealSupportCookie(
  params: { grantId: string; companyId: string; clerkUserId: string },
  now: Date = new Date(),
): string {
  const value: SupportCookie = {
    g: params.grantId,
    c: params.companyId,
    u: params.clerkUserId,
    e: now.getTime() + SUPPORT_COOKIE_MAX_AGE_SECONDS * 1000,
  };
  return seal(JSON.stringify(value));
}

/** The cookie's grant and company, if it opens, belongs to this person and hasn't expired. */
export function openSupportCookie(
  raw: string | undefined,
  clerkUserId: string,
  now: Date = new Date(),
): { grantId: string; companyId: string } | null {
  if (!raw || !secretBoxConfigured()) return null;
  let parsed: Partial<SupportCookie>;
  try {
    parsed = JSON.parse(open(raw)) as Partial<SupportCookie>;
  } catch (e) {
    if (e instanceof SecretBoxError || e instanceof SyntaxError) return null;
    throw e;
  }
  if (
    typeof parsed.g !== "string" ||
    typeof parsed.c !== "string" ||
    parsed.u !== clerkUserId ||
    typeof parsed.e !== "number" ||
    parsed.e <= now.getTime()
  ) {
    return null;
  }
  return { grantId: parsed.g, companyId: parsed.c };
}

export const SUPPORT_COOKIE_OPTIONS = {
  path: "/",
  maxAge: SUPPORT_COOKIE_MAX_AGE_SECONDS,
  sameSite: "lax",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
} as const;

// --- Resolving a request -----------------------------------------------------

/** The grant named by the cookie, if it is still live, for that company only. */
export async function findLiveSupportView(
  ref: { grantId: string; companyId: string },
  now: Date = new Date(),
): Promise<SupportView | null> {
  const [row] = await getDb()
    .select({
      grantId: supportAccessGrants.id,
      companyId: supportAccessGrants.companyId,
      expiresAt: supportAccessGrants.expiresAt,
      companyName: companies.name,
      entityType: companies.entityType,
      isDemo: companies.isDemo,
    })
    .from(supportAccessGrants)
    .innerJoin(companies, eq(companies.id, supportAccessGrants.companyId))
    .where(
      and(
        eq(supportAccessGrants.id, ref.grantId),
        eq(supportAccessGrants.companyId, ref.companyId),
        isNull(supportAccessGrants.revokedAt),
        gt(supportAccessGrants.expiresAt, now),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The support view this request is in, for a platform admin: the cookie must
 * open, be theirs and unexpired, and its grant must still be live.
 */
export async function resolveSupportView(clerkUserId: string): Promise<SupportView | null> {
  let raw: string | undefined;
  try {
    raw = (await cookies()).get(SUPPORT_COOKIE)?.value;
  } catch {
    // Outside a request (scripts, tests without a request scope).
    return null;
  }
  const ref = openSupportCookie(raw, clerkUserId);
  if (!ref) return null;
  return findLiveSupportView(ref);
}

/** The path this request is for, set by proxy.ts, and whether it is only a prefetch. */
async function requestPath(): Promise<{ path: string | null; prefetch: boolean }> {
  try {
    const h = await headers();
    return {
      path: h.get("x-alfa-path"),
      prefetch: h.has("next-router-prefetch") || h.get("purpose") === "prefetch",
    };
  } catch {
    return { path: null, prefetch: false };
  }
}

/**
 * Write the request to the company's audit log, and tell its admins the first
 * time the grant is used. Once per request and path (React's per-request cache);
 * prefetches aren't views, so they aren't logged.
 */
export async function recordSupportView(view: SupportView, actorUserId: string | null): Promise<void> {
  await recordSupportViewOnce(view.grantId, view.companyId, actorUserId);
}

// Keyed by plain values: React's cache compares arguments by identity.
const recordSupportViewOnce = cache(async (grantId: string, companyId: string, actorUserId: string | null) => {
  const { path, prefetch } = await requestPath();
  if (prefetch) return;
  await writeAudit({
    companyId,
    actorUserId,
    action: SUPPORT_ACTIONS.view,
    entityType: "support_access_grant",
    entityId: grantId,
    meta: { path },
  });
  await noteFirstUse({ grantId, companyId });
});

async function noteFirstUse(
  view: Pick<SupportView, "grantId" | "companyId">,
  now: Date = new Date(),
): Promise<void> {
  const [first] = await getDb()
    .update(supportAccessGrants)
    .set({ firstUsedAt: now })
    .where(
      and(
        eq(supportAccessGrants.id, view.grantId),
        eq(supportAccessGrants.companyId, view.companyId),
        isNull(supportAccessGrants.firstUsedAt),
      ),
    )
    .returning({ id: supportAccessGrants.id });
  if (!first) return;
  try {
    const { notify } = await import("@/lib/notifications");
    await notify({
      companyId: view.companyId,
      type: "support.access.used",
      title: "Alfa support is looking at your books",
      body: "Someone from Alfa support opened your books with the access you gave. They can only look. You can see what they opened in the audit log, and turn access off in Settings.",
      href: "/settings/security",
      entityType: "support_access_grant",
      entityId: view.grantId,
      awaitEmail: true,
    });
  } catch (err) {
    // Give the claim back, so the next page support opens tells the admins.
    await getDb()
      .update(supportAccessGrants)
      .set({ firstUsedAt: null })
      .where(
        and(
          eq(supportAccessGrants.id, view.grantId),
          eq(supportAccessGrants.companyId, view.companyId),
          eq(supportAccessGrants.firstUsedAt, now),
        ),
      )
      .catch(() => {});
    console.error(
      JSON.stringify({
        level: "error",
        msg: "support.first_use_notify_failed",
        companyId: view.companyId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
