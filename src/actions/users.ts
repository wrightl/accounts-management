"use server";

import { revalidatePath } from "next/cache";
import { refuseInDemo } from "@/lib/demo/guard";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { clerkClient } from "@clerk/nextjs/server";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { requireActionUser } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { mutate } from "@/lib/mutate";
import { isPlatformAdminRole, isTenantRole, type TenantRole } from "@/lib/roles";
import {
  countUserMemberships,
  ensureLocalUser,
  findUserByEmail,
  getMembership,
  listUserMemberships,
  normalizeEmail,
  upsertMembership,
} from "@/lib/users";
import { isPlatformAdminEmail } from "@/lib/bootstrap";
import {
  clerkErrorMessage,
  sendClerkInvitation,
} from "@/lib/clerk-invite";
import {
  changeCompanyMemberRole,
  removeCompanyMember,
  revokeCompanyInvite,
} from "@/lib/users/manage";
import {
  inviteUserRawFromFormData,
  parseInviteUserInput,
  parseProfileUpdateInput,
  parseRoleUpdateInput,
  parseUpdateUserInput,
  profileUpdateRawFromFormData,
  roleUpdateRawFromFormData,
  updateUserRawFromFormData,
} from "@/lib/users/schema";
import {
  parseUiPrefs,
  parseUiPrefsInput,
  UI_PREFS_COOKIE,
  uiPrefsFromFormData,
  serializeUiPrefsCookie,
  type UiPrefs,
} from "@/lib/ui-prefs";
import type { ActionResult } from "@/actions/result";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";

function splitName(name: string | null | undefined): { firstName?: string; lastName?: string } {
  const trimmed = name?.trim();
  if (!trimmed) return {};
  const parts = trimmed.split(/\s+/);
  const firstName = parts[0];
  const lastName = parts.slice(1).join(" ") || undefined;
  return { firstName, lastName };
}

async function clerkProfileImageFile(file: File): Promise<File> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const contentType = file.type?.startsWith("image/") ? file.type : "image/jpeg";
  const name = file.name?.trim() || "profile.jpg";
  return new File([bytes], name, { type: contentType });
}


export async function updateUserRole(
  userId: string,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseRoleUpdateInput(
    roleUpdateRawFromFormData(userId, formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return mutate(
    "users:manage",
    async ({ session, companyId }) => {
      const refused = refuseInDemo(session);
      if (refused) return refused;
      if (!session.userId) return { ok: false, error: "Not signed in" };
      return changeCompanyMemberRole({
        companyId,
        userId: parsed.data.userId,
        role: parsed.data.role,
        actingClerkUserId: session.userId,
      });
    },
    {
      audit: {
        action: "user.role",
        entityType: "user",
        entityId: parsed.data.userId,
        meta: { role: parsed.data.role },
      },
      paths: ["/users"],
    },
  );
}

export async function inviteUser(formData: FormData): Promise<ActionResult> {
  const parsed = parseInviteUserInput(inviteUserRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const email = normalizeEmail(parsed.data.email);
  const name = parsed.data.name?.trim() || null;
  const role = parsed.data.role;

  return mutate(
    "users:manage",
    async ({ session, companyId, localUserId }) => {
      const refused = refuseInDemo(session);
      if (refused) return refused;
      if (isPlatformAdminEmail(email)) {
        return {
          ok: false,
          error: "Platform operators cannot be invited to a company.",
        };
      }

      const { canInviteUser } = await import("@/lib/billing/entitlements");
      const inviteGate = await canInviteUser(companyId);
      if (!inviteGate.ok) {
        return { ok: false, error: inviteGate.error ?? "User limit reached." };
      }

      const existing = await findUserByEmail(email);
      if (isPlatformAdminRole(existing?.role)) {
        return {
          ok: false,
          error: "Platform operators cannot be invited to a company.",
        };
      }
      if (existing) {
        const alreadyMember = await getMembership(existing.id, companyId);
        if (alreadyMember || existing.companyId === companyId) {
          // Heal legacy rows that have companyId but no membership yet.
          if (!alreadyMember && existing.companyId === companyId) {
            const healRole = isTenantRole(existing.role) ? existing.role : role;
            await upsertMembership(existing.id, companyId, healRole);
          }
          return {
            ok: false,
            error: "This user is already a member of this company.",
          };
        }

        // A demo copy someone explored doesn't count as belonging elsewhere.
        const all = await listUserMemberships(existing.id);
        const memberships = all.filter((m) => !m.isDemo);
        const demoOnly = all.length > 0 && memberships.length === 0;
        const belongsElsewhere =
          memberships.length > 0 ||
          (!demoOnly && existing.companyId != null && existing.companyId !== companyId);
        const accountantOnly =
          existing.role === "accountant" &&
          memberships.every((m) => m.role === "accountant");

        if (belongsElsewhere) {
          if (role !== "accountant" || !accountantOnly) {
            return {
              ok: false,
              error: accountantOnly
                ? "This email already belongs to another company."
                : "Only accountants can be invited to additional companies. This user already has a non-accountant role elsewhere.",
            };
          }

          // Additional accountant membership — keep selected company; skip Clerk if signed in.
          const db = getDb();
          if (name && !existing.name) {
            await db
              .update(users)
              .set({ name })
              .where(eq(users.id, existing.id));
          }
          await upsertMembership(existing.id, companyId, "accountant");

          if (!existing.clerkUserId) {
            const invited = await sendClerkInvitation(email, {
              companyId,
              invitedByUserId: localUserId,
            });
            if (!invited.ok) return invited;
          }

          return { ok: true, id: existing.id };
        }
      }

      const db = getDb();
      let userId: string;

      if (existing) {
        // First membership for a pending invite (or re-invite before sign-in).
        await db
          .update(users)
          .set({
            name: name ?? existing.name,
            role,
            companyId,
            invitedByUserId: localUserId,
          })
          .where(eq(users.id, existing.id));
        await upsertMembership(existing.id, companyId, role);
        userId = existing.id;
      } else {
        const [created] = await db
          .insert(users)
          .values({
            email,
            name,
            role,
            clerkUserId: null,
            companyId,
            invitedByUserId: localUserId,
          })
          .returning({ id: users.id });
        userId = created.id;
        await upsertMembership(userId, companyId, role);
      }

      // Someone who has only explored a demo already has an account: no sign-up invitation.
      if (existing?.clerkUserId && (await listUserMemberships(existing.id)).some((m) => m.isDemo)) {
        return { ok: true, id: userId };
      }
      const invited = await sendClerkInvitation(email, {
        companyId,
        invitedByUserId: localUserId,
      });
      if (!invited.ok) return invited;

      return { ok: true, id: userId };
    },
    {
      audit: {
        action: "user.invite",
        entityType: "user",
        meta: { email, role },
      },
      paths: ["/users"],
    },
  );
}

export async function revokeUserInvite(userId: string): Promise<ActionResult> {
  return mutate(
    "users:manage",
    async ({ session, companyId }) => refuseInDemo(session) ?? revokeCompanyInvite({ companyId, userId }),
    {
      audit: {
        action: "user.invite.revoke",
        entityType: "user",
        entityId: userId,
      },
      paths: ["/users", `/users/${userId}/edit`],
    },
  );
}

export async function deleteUser(userId: string): Promise<ActionResult> {
  return mutate(
    "users:manage",
    async ({ session, companyId }) =>
      refuseInDemo(session) ??
      removeCompanyMember({
        companyId,
        userId,
        actingClerkUserId: session.userId,
      }),
    {
      audit: {
        action: "user.delete",
        entityType: "user",
        entityId: userId,
      },
      paths: [
        "/users",
        `/users/${userId}/edit`,
        "/reimbursements",
        "/expenses",
        "/dashboard",
      ],
    },
  );
}

export async function updateUser(userId: string, formData: FormData): Promise<ActionResult> {
  const parsed = parseUpdateUserInput(
    updateUserRawFromFormData(userId, formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const name = parsed.data.name?.trim() || null;
  const role = parsed.data.role;

  return mutate(
    "users:manage",
    async ({ session, companyId }) => {
      const refused = refuseInDemo(session);
      if (refused) return refused;
      const membership = await getMembership(parsed.data.userId, companyId);
      if (!membership) return { ok: false, error: "User not found" };

      const db = getDb();
      const [target] = await db
        .select()
        .from(users)
        .where(eq(users.id, parsed.data.userId))
        .limit(1);
      if (!target) return { ok: false, error: "User not found" };

      if (target.clerkUserId === session.userId && role !== membership.role) {
        return { ok: false, error: "You cannot change your own role" };
      }

      const membershipCount = await countUserMemberships(parsed.data.userId);
      if (membershipCount > 1 && role !== "accountant") {
        return {
          ok: false,
          error: "Users with access to multiple companies must remain accountants.",
        };
      }

      let email = target.email;
      if (!target.clerkUserId && parsed.data.email) {
        const nextEmail = normalizeEmail(parsed.data.email);
        if (nextEmail !== normalizeEmail(target.email)) {
          const duplicate = await findUserByEmail(nextEmail);
          if (duplicate && duplicate.id !== target.id) {
            return { ok: false, error: "Another user already uses this email." };
          }
          email = nextEmail;
        }
      }

      // One row serves every company the person belongs to, so its email and
      // name aren't this company's to change. A new email on a shared invite
      // would let whoever owns that address claim the other company's access.
      const nameChanged = name !== (target.name?.trim() || null);
      if (membershipCount > 1 && (email !== target.email || nameChanged)) {
        return {
          ok: false,
          error:
            "This person also belongs to another company, so you can only change their role here. To use a different email, revoke the invite and invite the new address.",
        };
      }

      if (
        target.clerkUserId &&
        name !== target.name
      ) {
        try {
          const client = await clerkClient();
          await client.users.updateUser(target.clerkUserId, splitName(name));
        } catch (err) {
          return { ok: false, error: clerkErrorMessage(err) };
        }
      }

      const userPatch: {
        name: string | null;
        email: string;
        role?: TenantRole;
      } = {
        name,
        email,
      };
      if (target.companyId === companyId) {
        userPatch.role = role;
      }

      await db
        .update(users)
        .set(userPatch)
        .where(eq(users.id, parsed.data.userId));
      await upsertMembership(parsed.data.userId, companyId, role);

      return { ok: true, id: parsed.data.userId };
    },
    {
      audit: {
        action: "user.update",
        entityType: "user",
        entityId: parsed.data.userId,
        meta: { role },
      },
      paths: ["/users", `/users/${parsed.data.userId}/edit`],
    },
  );
}

export async function updateOwnProfile(formData: FormData): Promise<ActionResult> {
  const parsed = parseProfileUpdateInput(
    profileUpdateRawFromFormData(formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const authz = await requireActionUser();

  if (!authz.ok) return authz;

  const session = authz.user;
  const localUserId = await ensureLocalUser(session);
  const name = parsed.data.name?.trim() || null;

  const db = getDb();
  const [target] = await db
    .select()
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  if (!target) return { ok: false, error: "User not found" };

  if (
    target.clerkUserId &&
    name !== target.name
  ) {
    try {
      const client = await clerkClient();
      await client.users.updateUser(target.clerkUserId, splitName(name));
    } catch (err) {
      return { ok: false, error: clerkErrorMessage(err) };
    }
  }

  await db.update(users).set({ name }).where(eq(users.id, localUserId));

  if (session.companyId) {
    await writeAudit({
      companyId: session.companyId,
      actorUserId: localUserId,
      action: "user.profile.update",
      entityType: "user",
      entityId: localUserId,
    });
  }

  revalidatePath("/profile");
  revalidatePath("/platform/profile");
  revalidatePath("/", "layout");

  return { ok: true, id: localUserId };
}

async function writeUiPrefsCookie(prefs: UiPrefs) {
  const jar = await cookies();
  jar.set(UI_PREFS_COOKIE, serializeUiPrefsCookie(prefs), {
    path: "/",
    maxAge: 31536000,
    sameSite: "lax",
    httpOnly: false,
  });
}

export async function updateOwnUiPrefs(formData: FormData): Promise<ActionResult> {
  const parsed = parseUiPrefsInput(uiPrefsFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const authz = await requireActionUser();

  if (!authz.ok) return authz;

  const session = authz.user;
  const localUserId = await ensureLocalUser(session);
  const prefs = parseUiPrefs(parsed.data);

  const db = getDb();
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  if (!target) return { ok: false, error: "User not found" };

  await db
    .update(users)
    .set({ uiPrefs: prefs })
    .where(eq(users.id, localUserId));

  await writeUiPrefsCookie(prefs);

  if (session.companyId) {
    await writeAudit({
      companyId: session.companyId,
      actorUserId: localUserId,
      action: "user.ui_prefs.update",
      entityType: "user",
      entityId: localUserId,
    });
  }

  revalidatePath("/profile");
  revalidatePath("/platform/profile");
  revalidatePath("/", "layout");

  return { ok: true, id: localUserId };
}

const PROFILE_PICTURE_MAX_BYTES = 2 * 1024 * 1024;

function validateProfilePicture(file: File): string | null {
  if (file.size === 0) return "Choose an image file";
  if (file.size > PROFILE_PICTURE_MAX_BYTES) {
    return "Profile picture must be under 2 MB";
  }
  const contentType = file.type || "application/octet-stream";
  if (!contentType.startsWith("image/")) {
    return "Profile picture must be an image";
  }
  return null;
}

export async function uploadProfilePicture(formData: FormData): Promise<ActionResult> {
  const file = formData.get("photo");
  if (!(file instanceof File)) {
    return {
      ok: false,
      error: "Choose an image file",
      fieldErrors: { photo: "Choose an image file" },
    };
  }

  const validationError = validateProfilePicture(file);
  if (validationError) {
    return {
      ok: false,
      error: validationError,
      fieldErrors: { photo: validationError },
    };
  }

  const authz = await requireActionUser();

  if (!authz.ok) return authz;

  const session = authz.user;
  const localUserId = await ensureLocalUser(session);

  try {
    const client = await clerkClient();
    const clerkFile = await clerkProfileImageFile(file);
    await client.users.updateUserProfileImage(session.userId, { file: clerkFile });
  } catch (err) {
    const message = clerkErrorMessage(err);
    return { ok: false, error: message, fieldErrors: { photo: message } };
  }

  await writeAudit({
    companyId: session.companyId,
    actorUserId: localUserId,
    action: "user.profile.picture",
    entityType: "user",
    entityId: localUserId,
  });

  revalidatePath("/profile");
  revalidatePath("/platform/profile");
  revalidatePath("/", "layout");

  return { ok: true, id: localUserId };
}

export async function removeProfilePicture(): Promise<ActionResult> {
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  const session = authz.user;
  const localUserId = await ensureLocalUser(session);

  try {
    const client = await clerkClient();
    await client.users.deleteUserProfileImage(session.userId);
  } catch (err) {
    return { ok: false, error: clerkErrorMessage(err) };
  }

  await writeAudit({
    companyId: session.companyId,
    actorUserId: localUserId,
    action: "user.profile.picture.remove",
    entityType: "user",
    entityId: localUserId,
  });

  revalidatePath("/profile");
  revalidatePath("/platform/profile");
  revalidatePath("/", "layout");

  return { ok: true, id: localUserId };
}

/**
 * Switch the signed-in user's active company to another membership.
 * Redirects to /dashboard so company-scoped URLs do not leak across tenants.
 */
export async function switchCompany(companyId: string): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(companyId);
  if (!parsed.success) {
    return { ok: false, error: "Invalid company" };
  }

  const authz = await requireActionUser();

  if (!authz.ok) return authz;

  const session = authz.user;
  const localUserId = await ensureLocalUser(session);
  const membership = await getMembership(localUserId, parsed.data);
  if (!membership) {
    return { ok: false, error: "You do not have access to that company." };
  }

  const db = getDb();
  await db
    .update(users)
    .set({ companyId: parsed.data, role: membership.role })
    .where(eq(users.id, localUserId));

  await writeAudit({
    companyId: parsed.data,
    actorUserId: localUserId,
    action: "user.company.switch",
    entityType: "company",
    entityId: parsed.data,
  });

  revalidatePath("/", "layout");
  redirect("/dashboard");
}
