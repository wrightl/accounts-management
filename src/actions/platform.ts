"use server";

import { z } from "zod";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import { clerkClient } from "@clerk/nextjs/server";
import { getDb } from "@/db";
import {
  companies,
  companyBilling,
  companyMemberships,
  companySupportNotes,
  inboundEmailJobs,
  sendJobs,
  subscriptionTiers,
  users,
} from "@/db/schema";
import { platformMutate } from "@/lib/platform";
import { isPlatformAdminEmail } from "@/lib/bootstrap";
import {
  findUserByEmail,
  getMembership,
  listUserMemberships,
  normalizeEmail,
  removeMembership,
  upsertMembership,
} from "@/lib/users";
import {
  changeCompanyMemberRole,
  removeCompanyMember,
  resendClerkInvitation,
  revokeClerkInvitations,
  revokeCompanyInvite,
} from "@/lib/users/manage";
import {
  adminDismissInboundEmailJob,
  adminRetryInboundEmailJob,
  drainInboundEmailJobs,
} from "@/lib/expenses/inbound-email";
import { processSendJob } from "@/lib/outbox";
import { runDailyCron } from "@/lib/cron-daily";
import { updatePlatformSettings } from "@/lib/platform-settings";
import { getCurrentUser } from "@/lib/auth";
import { logPlatformEvent } from "@/lib/platform-log";
import { clerkErrorMessage, isClerkNotFound, sendClerkInvitation } from "@/lib/clerk-invite";
import type { ActionResult } from "@/actions/result";
import {
  isTenantRole,
  TENANT_ROLES,
  type TenantRole,
} from "@/lib/roles";
import {
  companyInviteAdminRawFromFormData,
  parseCompanyInviteAdminInput,
  parseCompanySupportNoteInput,
  parseDeleteCompanyInput,
  parseExtendTrialInput,
  parseGrantComplimentaryInput,
  parsePlatformInviteAdminInput,
  parsePlatformSettingsInput,
  parseSuspendCompanyInput,
  parseUpdateTierInput,
  platformInviteAdminRawFromFormData,
  platformSettingsRawFromFormData,
} from "@/lib/platform/schema";
import { deleteCompanyById } from "@/lib/companies/delete";
import { NotDemoCompanyError, resetDemoCompany } from "@/lib/demo/reset";
import { deleteDemoCopy, extendDemoCopy, isDemoCopy } from "@/lib/demo/copy";

async function inboundJobCompanyId(jobId: string): Promise<string | null> {
  const [job] = await getDb()
    .select({ companyId: inboundEmailJobs.companyId })
    .from(inboundEmailJobs)
    .where(eq(inboundEmailJobs.id, jobId))
    .limit(1);
  return job?.companyId ?? null;
}

export async function suspendCompany(
  companyId: string,
  reason?: string,
): Promise<ActionResult> {
  const parsed = parseSuspendCompanyInput({
    companyId,
    reason: reason ?? "",
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const { companyId: id, reason: suspendedReason } = parsed.data;

  return platformMutate(
    async () => {
      const db = getDb();
      const [updated] = await db
        .update(companies)
        .set({
          suspendedAt: new Date(),
          suspendedReason,
          updatedAt: new Date(),
        })
        .where(eq(companies.id, id))
        .returning({ id: companies.id });
      if (!updated) return { ok: false, error: "Company not found" };
      return { ok: true, id: updated.id };
    },
    {
      audit: {
        action: "platform.company.suspend",
        entityType: "company",
        entityId: id,
        companyId: id,
        meta: suspendedReason ? { reason: suspendedReason } : undefined,
      },
      paths: [
        "/platform",
        "/platform/companies",
        `/platform/companies/${id}`,
      ],
    },
  );
}

export async function unsuspendCompany(companyId: string): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(companyId);
  if (!parsed.success) return { ok: false, error: "Invalid company id" };

  return platformMutate(
    async () => {
      const db = getDb();
      const [updated] = await db
        .update(companies)
        .set({
          suspendedAt: null,
          suspendedReason: null,
          updatedAt: new Date(),
        })
        .where(eq(companies.id, parsed.data))
        .returning({ id: companies.id });
      if (!updated) return { ok: false, error: "Company not found" };
      return { ok: true, id: updated.id };
    },
    {
      audit: {
        action: "platform.company.unsuspend",
        entityType: "company",
        entityId: companyId,
        companyId,
      },
      paths: [
        "/platform",
        "/platform/companies",
        `/platform/companies/${companyId}`,
      ],
    },
  );
}

export async function deleteCompanyAsPlatform(
  companyId: string,
  confirmationName: string,
): Promise<ActionResult> {
  const parsed = parseDeleteCompanyInput({ companyId, confirmationName });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return platformMutate(
    async () => {
      const [target] = await getDb()
        .select({ name: companies.name, isDemo: companies.isDemo, demoExpiresAt: companies.demoExpiresAt })
        .from(companies)
        .where(eq(companies.id, parsed.data.companyId))
        .limit(1);
      if (target && isDemoCopy(target)) {
        // A prospect's demo copy: its owner keeps their account, as when it expires.
        if (target.name.trim() !== parsed.data.confirmationName.trim()) {
          const error = "Type the company name exactly to confirm deletion";
          return { ok: false, error, fieldErrors: { confirmationName: error } };
        }
        if (!(await deleteDemoCopy(parsed.data.companyId, "platform.demo_copy.deleted"))) {
          return { ok: false, error: "Couldn't delete the demo copy" };
        }
        return { ok: true, id: parsed.data.companyId };
      }
      const result = await deleteCompanyById(
        parsed.data.companyId,
        parsed.data.confirmationName,
      );
      if (!result.ok) return result;
      return { ok: true, id: result.id };
    },
    {
      audit: {
        action: "platform.company.delete",
        entityType: "company",
        entityId: parsed.data.companyId,
        companyId: null,
        meta: { confirmationName: parsed.data.confirmationName },
      },
      paths: ["/platform", "/platform/companies"],
    },
  );
}

/** Rebuild a demo company's records so they run up to today. Demo companies only. */
export async function resetDemoCompanyAsPlatform(companyId: string): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(companyId);
  if (!parsed.success) return { ok: false, error: "Company not found" };

  return platformMutate(
    async ({ localUserId }) => {
      try {
        await resetDemoCompany({ companyId: parsed.data, actorUserId: localUserId });
      } catch (err) {
        if (err instanceof NotDemoCompanyError) return { ok: false, error: err.message };
        throw err;
      }
      return { ok: true, id: parsed.data };
    },
    {
      audit: {
        action: "platform.company.demo_reset",
        entityType: "company",
        entityId: parsed.data,
        companyId: null,
      },
      paths: [`/platform/companies/${parsed.data}`],
    },
  );
}

/** Keep a prospect's demo copy for longer, counted from today or its current expiry, whichever is later. */
export async function extendDemoCopyAsPlatform(companyId: string, days: number): Promise<ActionResult> {
  const parsed = z
    .object({ companyId: z.string().uuid(), days: z.number().int().min(1).max(90) })
    .safeParse({ companyId, days });
  if (!parsed.success) return { ok: false, error: "Choose between 1 and 90 days" };

  return platformMutate(
    async () => {
      const expiresAt = await extendDemoCopy(parsed.data.companyId, parsed.data.days);
      if (!expiresAt) return { ok: false, error: "Only a prospect's demo copy has an expiry to extend" };
      return { ok: true, id: parsed.data.companyId };
    },
    {
      audit: {
        action: "platform.demo_copy.extended",
        entityType: "company",
        entityId: parsed.data.companyId,
        companyId: parsed.data.companyId,
        meta: { days: parsed.data.days },
      },
      paths: [`/platform/companies/${parsed.data.companyId}`, "/platform/companies"],
    },
  );
}

export async function addCompanySupportNote(
  companyId: string,
  body: string,
): Promise<ActionResult> {
  const parsed = parseCompanySupportNoteInput({ companyId, body });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const { companyId: id, body: text } = parsed.data;

  return platformMutate(
    async ({ localUserId }) => {
      const db = getDb();
      const [note] = await db
        .insert(companySupportNotes)
        .values({
          companyId: id,
          authorUserId: localUserId,
          body: text,
        })
        .returning({ id: companySupportNotes.id });
      return { ok: true, id: note.id };
    },
    {
      audit: {
        action: "platform.company.note",
        entityType: "company",
        entityId: id,
        companyId: id,
      },
      paths: [`/platform/companies/${id}`],
    },
  );
}

/** Invite an admin into a specific company from the platform portal. */
export async function platformInviteCompanyAdmin(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseCompanyInviteAdminInput(
    companyInviteAdminRawFromFormData(formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const email = normalizeEmail(parsed.data.email);
  const name = parsed.data.name;
  const companyId = parsed.data.companyId;
  const role: TenantRole = "admin";

  return platformMutate(
    async ({ localUserId }) => {
      const existing = await findUserByEmail(email);
      if (existing) {
        const alreadyMember = await getMembership(existing.id, companyId);
        if (alreadyMember || existing.companyId === companyId) {
          if (!alreadyMember && existing.companyId === companyId) {
            const healRole = isTenantRole(existing.role) ? existing.role : role;
            await upsertMembership(existing.id, companyId, healRole);
          }
          return {
            ok: false,
            error: "This user is already a member of this company.",
          };
        }
        const memberships = await listUserMemberships(existing.id);
        if (memberships.length > 0 || existing.companyId != null) {
          return {
            ok: false,
            error:
              "This email already belongs to another company. Only accountants can join multiple companies.",
          };
        }
      }

      const db = getDb();
      let userId: string;

      if (existing) {
        await db
          .update(users)
          .set({
            name: name ?? existing.name,
            role,
            companyId,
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
            companyId,
          })
          .returning({ id: users.id });
        await upsertMembership(created.id, companyId, role);
        userId = created.id;
      }

      const invited = await sendClerkInvitation(email, { companyId, invitedByUserId: localUserId });
      if (!invited.ok) {
        // Undo the local rows so the admin can fix the problem and retry.
        if (existing) {
          await removeMembership(existing.id, companyId);
          await db
            .update(users)
            .set({
              name: existing.name,
              role: existing.role,
              companyId: existing.companyId,
            })
            .where(eq(users.id, existing.id));
        } else {
          await db.delete(users).where(eq(users.id, userId));
        }
        return invited;
      }

      return { ok: true, id: userId };
    },
    {
      audit: {
        action: "platform.company.invite_admin",
        entityType: "user",
        companyId,
        meta: { email },
      },
      paths: [`/platform/companies/${companyId}`],
    },
  );
}

/**
 * Make someone a platform operator. An existing user keeps their company and
 * memberships and gains platform access alongside them; a new email gets a
 * user row with no company and a Clerk invitation.
 */
export async function invitePlatformAdmin(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parsePlatformInviteAdminInput(
    platformInviteAdminRawFromFormData(formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const email = normalizeEmail(parsed.data.email);
  const name = parsed.data.name;

  return platformMutate(
    async ({ localUserId }) => {
      const existing = await findUserByEmail(email);
      const db = getDb();
      if (existing) {
        if (existing.isPlatformAdmin) {
          return { ok: false, error: "This email is already a platform admin." };
        }
        // They already have an account (or a pending company invite), so
        // there is nothing to send: their next sign-in can open the portal.
        await db
          .update(users)
          .set({ isPlatformAdmin: true })
          .where(eq(users.id, existing.id));
        return { ok: true, id: existing.id };
      }

      const [created] = await db
        .insert(users)
        .values({
          email,
          name,
          isPlatformAdmin: true,
          companyId: null,
          clerkUserId: null,
        })
        .returning({ id: users.id });

      const invited = await sendClerkInvitation(email, { invitedByUserId: localUserId });
      if (!invited.ok) {
        await db.delete(users).where(eq(users.id, created.id));
        return invited;
      }

      return { ok: true, id: created.id };
    },
    {
      audit: {
        action: "platform.user.invite_admin",
        entityType: "user",
        companyId: null,
        meta: { email },
      },
      paths: ["/platform/users"],
    },
  );
}

export async function updatePlatformSettingsAction(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parsePlatformSettingsInput(
    platformSettingsRawFromFormData(formData),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const {
    maintenanceBanner,
    defaultReceiptOcrProvider,
    defaultReceiptOcrModel,
    assistantModel,
    stripePriceEssentialsMonthly,
    stripePriceEssentialsYearly,
    stripePricePremiumMonthly,
    stripePricePremiumYearly,
  } = parsed.data;

  return platformMutate(
    async () => {
      await updatePlatformSettings({
        maintenanceBanner,
        defaultReceiptOcrProvider,
        defaultReceiptOcrModel,
        assistantModel,
        stripePriceEssentialsMonthly,
        stripePriceEssentialsYearly,
        stripePricePremiumMonthly,
        stripePricePremiumYearly,
      });
      const { invalidateStripeCatalogCache } = await import(
        "@/lib/billing/catalog"
      );
      invalidateStripeCatalogCache();
      return { ok: true, id: "1" };
    },
    {
      audit: {
        action: "platform.settings.update",
        entityType: "platform_settings",
        entityId: "1",
        companyId: null,
        meta: {
          defaultReceiptOcrProvider,
          hasBanner: Boolean(maintenanceBanner),
          hasStripePriceIds: Boolean(
            stripePriceEssentialsMonthly ||
              stripePriceEssentialsYearly ||
              stripePricePremiumMonthly ||
              stripePricePremiumYearly,
          ),
        },
      },
      paths: ["/platform/settings", "/platform", "/pricing"],
    },
  );
}

export async function refreshStripeCatalogAction(): Promise<ActionResult> {
  return platformMutate(
    async () => {
      const { invalidateStripeCatalogCache } = await import(
        "@/lib/billing/catalog"
      );
      invalidateStripeCatalogCache();
      return { ok: true, id: "stripe-catalog" };
    },
    {
      audit: {
        action: "platform.settings.refresh_stripe_catalog",
        entityType: "platform_settings",
        entityId: "1",
        companyId: null,
      },
      paths: ["/platform/settings", "/pricing"],
    },
  );
}

export async function platformRetryInboundJob(
  jobId: string,
): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(jobId);
  if (!parsed.success) return { ok: false, error: "Invalid job id" };

  let companyId: string | null = null;
  return platformMutate(
    async () => {
      companyId = await inboundJobCompanyId(parsed.data);
      const result = await adminRetryInboundEmailJob(parsed.data);
      if (!result.ok) return { ok: false, error: result.error ?? "Retry failed" };
      return { ok: true, id: jobId };
    },
    {
      audit: () => ({
        action: "platform.inbound_email.retry",
        entityType: "inbound_email_job",
        entityId: jobId,
        companyId,
      }),
      paths: ["/platform/jobs", "/platform"],
    },
  );
}

export async function platformDismissInboundJob(
  jobId: string,
  reason?: string,
): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(jobId);
  if (!parsed.success) return { ok: false, error: "Invalid job id" };

  let companyId: string | null = null;
  return platformMutate(
    async () => {
      companyId = await inboundJobCompanyId(parsed.data);
      const result = await adminDismissInboundEmailJob(parsed.data, reason);
      if (!result.ok) return { ok: false, error: result.error ?? "Dismiss failed" };
      return { ok: true, id: jobId };
    },
    {
      audit: () => ({
        action: "platform.inbound_email.dismiss",
        entityType: "inbound_email_job",
        entityId: jobId,
        companyId,
        meta: reason?.trim() ? { reason: reason.trim() } : undefined,
      }),
      paths: ["/platform/jobs", "/platform"],
    },
  );
}

/** Reset a failed send job and process it now. */
async function retrySendJob(
  jobId: string,
): Promise<{ companyId: string | null; result: ActionResult }> {
  const db = getDb();
  const [job] = await db
    .select()
    .from(sendJobs)
    .where(eq(sendJobs.id, jobId))
    .limit(1);
  if (!job) return { companyId: null, result: { ok: false, error: "Send job not found" } };
  if (job.status !== "failed") {
    return {
      companyId: job.companyId,
      result: { ok: false, error: "Only failed send jobs can be retried." },
    };
  }

  const [company] = await db
    .select({ suspendedAt: companies.suspendedAt })
    .from(companies)
    .where(eq(companies.id, job.companyId))
    .limit(1);
  if (company?.suspendedAt) {
    return {
      companyId: job.companyId,
      result: {
        ok: false,
        error: "Cannot retry send jobs for a suspended company.",
      },
    };
  }

  await db
    .update(sendJobs)
    .set({
      status: "pending",
      attempts: 0,
      lastError: null,
      sentAt: null,
    })
    .where(eq(sendJobs.id, jobId));

  const result = await processSendJob(jobId);
  if (!result.ok) {
    return {
      companyId: job.companyId,
      result: { ok: false, error: result.error ?? "Retry failed" },
    };
  }
  return { companyId: job.companyId, result: { ok: true, id: jobId } };
}

export async function platformRetrySendJob(jobId: string): Promise<ActionResult> {
  const parsed = z.string().uuid().safeParse(jobId);
  if (!parsed.success) return { ok: false, error: "Invalid job id" };

  let companyId: string | null = null;
  return platformMutate(
    async () => {
      const result = await retrySendJob(parsed.data);
      companyId = result.companyId;
      return result.result;
    },
    {
      audit: () => ({
        action: "platform.send_job.retry",
        entityType: "send_job",
        entityId: jobId,
        companyId,
      }),
      paths: ["/platform/jobs", "/platform"],
    },
  );
}

export async function platformRunDailyCron(): Promise<ActionResult> {
  return platformMutate(
    async () => {
      const summary = await runDailyCron();
      await logPlatformEvent({
        level: "info",
        source: "cron.daily.manual",
        message: "Platform admin triggered daily cron",
        meta: summary,
      });
      return { ok: true, id: "cron-daily" };
    },
    {
      audit: {
        action: "platform.cron.daily",
        entityType: "cron",
        entityId: "daily",
        companyId: null,
      },
      paths: ["/platform/health", "/platform"],
    },
  );
}

/** Client error boundary — inserts a log row only; no auth required. */
export async function reportClientError(params: {
  message: string;
  digest?: string;
}): Promise<ActionResult> {
  const message = String(params.message ?? "").slice(0, 2000) || "Unknown client error";
  const digest = params.digest ? String(params.digest).slice(0, 200) : null;
  // Callable by anyone (error boundaries render on public pages too). Only
  // signed-in users may write to platform_logs; anonymous reports go to
  // stdout so they cannot be used to flood the database.
  const session = await getCurrentUser();
  if (!session) {
    console.error(
      JSON.stringify({ level: "error", msg: "client.error", message, digest, anonymous: true }),
    );
    return { ok: true };
  }
  await logPlatformEvent({
    level: "error",
    source: "client.error",
    message,
    digest,
    companyId: session.companyId,
    actorUserId: session.localUserId,
  });
  return { ok: true };
}

export async function grantComplimentaryAccess(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseGrantComplimentaryInput({
    companyId: formData.get("companyId") ?? "",
    note: formData.get("note") ?? "",
    expiresAt: formData.get("expiresAt") ?? "",
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return platformMutate(
    async ({ localUserId }) => {
      const { ensureCompanyBilling } = await import(
        "@/lib/billing/company-billing"
      );
      await ensureCompanyBilling(parsed.data.companyId);
      const db = getDb();
      const [row] = await db
        .select({ status: companyBilling.status })
        .from(companyBilling)
        .where(eq(companyBilling.companyId, parsed.data.companyId))
        .limit(1);
      // Not on a paid subscription: Stripe would keep billing a company that
      // is meant to be free. Trials (running or ended), cancelled and unpaid are fine.
      if (row?.status === "active" || row?.status === "past_due") {
        return {
          ok: false,
          error:
            "This company has a paid subscription. Complimentary access can't be granted until it is cancelled.",
        };
      }
      const expiresAt = parsed.data.expiresAt
        ? new Date(parsed.data.expiresAt)
        : null;
      await db
        .update(companyBilling)
        .set({
          access: "complimentary_unlimited",
          complimentaryGrantedAt: new Date(),
          complimentaryGrantedByUserId: localUserId,
          complimentaryNote: parsed.data.note,
          complimentaryExpiresAt: expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(companyBilling.companyId, parsed.data.companyId));

      try {
        const { sendBillingEmail } = await import("@/lib/billing/emails");
        await sendBillingEmail(
          parsed.data.companyId,
          "complimentary_granted",
          `grant_${Date.now()}`,
        );
      } catch {
        /* best-effort */
      }

      return { ok: true, id: parsed.data.companyId };
    },
    {
      audit: {
        action: "platform.billing.complimentary_grant",
        entityType: "company",
        entityId: parsed.data.companyId,
        companyId: parsed.data.companyId,
        meta: { note: parsed.data.note },
      },
      paths: [
        `/platform/companies/${parsed.data.companyId}`,
        "/platform/billing",
      ],
    },
  );
}

export async function revokeComplimentaryAccess(
  companyId: string,
): Promise<ActionResult> {
  if (!z.string().uuid().safeParse(companyId).success) {
    return { ok: false, error: "Invalid company id" };
  }

  return platformMutate(
    async () => {
      const db = getDb();
      await db
        .update(companyBilling)
        .set({
          access: "standard",
          complimentaryGrantedAt: null,
          complimentaryGrantedByUserId: null,
          complimentaryNote: null,
          complimentaryExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(companyBilling.companyId, companyId));
      return { ok: true, id: companyId };
    },
    {
      audit: {
        action: "platform.billing.complimentary_revoke",
        entityType: "company",
        entityId: companyId,
        companyId,
      },
      paths: [`/platform/companies/${companyId}`, "/platform/billing"],
    },
  );
}

export async function extendCompanyTrial(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseExtendTrialInput({
    companyId: formData.get("companyId") ?? "",
    days: formData.get("days") ?? "7",
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return platformMutate(
    async () => {
      const { ensureCompanyBilling } = await import(
        "@/lib/billing/company-billing"
      );
      await ensureCompanyBilling(parsed.data.companyId);
      const db = getDb();
      const [row] = await db
        .select()
        .from(companyBilling)
        .where(eq(companyBilling.companyId, parsed.data.companyId))
        .limit(1);
      if (row && (row.status === "active" || row.status === "past_due")) {
        return {
          ok: false,
          error:
            "This company has a paid subscription. Extending a trial would replace its plan.",
        };
      }
      const base =
        row?.trialEndsAt && row.trialEndsAt.getTime() > Date.now()
          ? row.trialEndsAt
          : new Date();
      const next = new Date(base);
      next.setUTCDate(next.getUTCDate() + parsed.data.days);
      await db
        .update(companyBilling)
        .set({
          plan: "trial",
          status: "trialing",
          trialEndsAt: next,
          updatedAt: new Date(),
        })
        .where(eq(companyBilling.companyId, parsed.data.companyId));
      return { ok: true, id: parsed.data.companyId };
    },
    {
      audit: {
        action: "platform.billing.extend_trial",
        entityType: "company",
        entityId: parsed.data.companyId,
        companyId: parsed.data.companyId,
        meta: { days: parsed.data.days },
      },
      paths: [
        `/platform/companies/${parsed.data.companyId}`,
        "/platform/billing",
      ],
    },
  );
}

export async function updateSubscriptionTier(
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parseUpdateTierInput({
    slug: formData.get("slug") ?? "",
    maxUsers: formData.get("maxUsers") ?? "0",
    vatExport: formData.get("vatExport") ?? "",
    liveBankFeed: formData.get("liveBankFeed") ?? "",
    prioritySupport: formData.get("prioritySupport") ?? "",
    invoiceTemplates: formData.get("invoiceTemplates") ?? "",
    invoiceDesigner: formData.get("invoiceDesigner") ?? "",
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return platformMutate(
    async () => {
      const db = getDb();
      await db
        .update(subscriptionTiers)
        .set({
          maxUsers: parsed.data.maxUsers,
          vatExport: parsed.data.vatExport,
          liveBankFeed: parsed.data.liveBankFeed,
          prioritySupport: parsed.data.prioritySupport,
          invoiceTemplates: parsed.data.invoiceTemplates,
          invoiceDesigner: parsed.data.invoiceDesigner,
          updatedAt: new Date(),
        })
        .where(eq(subscriptionTiers.slug, parsed.data.slug));
      return { ok: true, id: parsed.data.slug };
    },
    {
      audit: {
        action: "platform.billing.tier_update",
        entityType: "subscription_tier",
        entityId: parsed.data.slug,
        companyId: null,
        meta: parsed.data,
      },
      paths: ["/platform/billing/tiers", "/platform/billing"],
    },
  );
}

const uuidSchema = z.string().uuid();
const jobIdsSchema = z.array(z.string().uuid()).min(1).max(100);

function companyMemberPaths(companyId: string) {
  return ["/platform/companies", `/platform/companies/${companyId}`];
}

export async function platformChangeMemberRole(
  companyId: string,
  userId: string,
  role: string,
): Promise<ActionResult> {
  const parsed = z
    .object({ companyId: uuidSchema, userId: uuidSchema, role: z.enum(TENANT_ROLES) })
    .safeParse({ companyId, userId, role });
  if (!parsed.success) return { ok: false, error: "Invalid member or role" };

  return platformMutate(
    () => changeCompanyMemberRole(parsed.data),
    {
      audit: {
        action: "platform.company.member_role",
        entityType: "user",
        entityId: userId,
        companyId,
        meta: { role: parsed.data.role },
      },
      paths: companyMemberPaths(companyId),
    },
  );
}

export async function platformRemoveCompanyMember(
  companyId: string,
  userId: string,
): Promise<ActionResult> {
  if (!uuidSchema.safeParse(companyId).success || !uuidSchema.safeParse(userId).success) {
    return { ok: false, error: "Invalid member" };
  }

  return platformMutate(
    () => removeCompanyMember({ companyId, userId }),
    {
      audit: {
        action: "platform.company.member_remove",
        entityType: "user",
        entityId: userId,
        companyId,
      },
      paths: companyMemberPaths(companyId),
    },
  );
}

export async function platformRevokeCompanyInvite(
  companyId: string,
  userId: string,
): Promise<ActionResult> {
  if (!uuidSchema.safeParse(companyId).success || !uuidSchema.safeParse(userId).success) {
    return { ok: false, error: "Invalid member" };
  }

  return platformMutate(
    () => revokeCompanyInvite({ companyId, userId }),
    {
      audit: {
        action: "platform.company.invite_revoke",
        entityType: "user",
        entityId: userId,
        companyId,
      },
      paths: companyMemberPaths(companyId),
    },
  );
}

export async function platformResendCompanyInvite(
  companyId: string,
  userId: string,
): Promise<ActionResult> {
  if (!uuidSchema.safeParse(companyId).success || !uuidSchema.safeParse(userId).success) {
    return { ok: false, error: "Invalid member" };
  }

  return platformMutate(
    async ({ localUserId }) => {
      if (!(await getMembership(userId, companyId))) {
        return { ok: false, error: "User not found" };
      }
      const [target] = await getDb()
        .select({ email: users.email, clerkUserId: users.clerkUserId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!target) return { ok: false, error: "User not found" };
      if (target.clerkUserId) {
        return { ok: false, error: "This user has already signed in." };
      }
      const sent = await resendClerkInvitation(target.email, {
        companyId,
        invitedByUserId: localUserId,
      });
      if (!sent.ok) return sent;
      return { ok: true, id: userId };
    },
    {
      audit: {
        action: "platform.company.invite_resend",
        entityType: "user",
        entityId: userId,
        companyId,
      },
      paths: [`/platform/companies/${companyId}`],
    },
  );
}

/** Clerk refused to remove the account, so the local delete is rolled back. */
class ClerkRemovalFailed extends Error {
  constructor(readonly result: ActionResult) {
    super("clerk removal failed");
  }
}

/**
 * Take away someone's platform access. Someone who also belongs to a company
 * keeps their account and only loses the portal. Someone who only ever had
 * the portal loses their Clerk account (or pending invite) and local row.
 * Env-allowlisted emails are re-seeded, so they cannot be removed here.
 */
export async function removePlatformAdmin(userId: string): Promise<ActionResult> {
  if (!uuidSchema.safeParse(userId).success) return { ok: false, error: "Invalid user" };

  let email: string | null = null;
  let accountDeleted = false;
  return platformMutate(
    async ({ localUserId }) => {
      if (userId === localUserId) {
        return { ok: false, error: "You cannot remove yourself." };
      }
      const db = getDb();
      const [target] = await db
        .select({ email: users.email, isPlatformAdmin: users.isPlatformAdmin })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!target?.isPlatformAdmin) {
        return { ok: false, error: "Platform admin not found" };
      }
      email = target.email;
      if (isPlatformAdminEmail(target.email)) {
        return {
          ok: false,
          error:
            "This admin comes from the PLATFORM_ADMIN_EMAILS allowlist. Remove them from that environment variable instead.",
        };
      }

      try {
        return await db.transaction(async (tx) => {
          // Whether they belong to a company is decided in the delete itself,
          // so a membership added meanwhile is never deleted with the row. The
          // Clerk id comes from the deleted row, not the read above, so an
          // invite claimed in between is deleted as an account, not left live.
          const [deleted] = await tx
            .delete(users)
            .where(
              and(
                eq(users.id, userId),
                eq(users.isPlatformAdmin, true),
                isNull(users.companyId),
                notExists(
                  tx
                    .select({ one: sql`1` })
                    .from(companyMemberships)
                    .where(eq(companyMemberships.userId, users.id)),
                ),
              ),
            )
            .returning({ id: users.id, clerkUserId: users.clerkUserId, email: users.email });

          if (!deleted) {
            const [cleared] = await tx
              .update(users)
              .set({ isPlatformAdmin: false })
              .where(and(eq(users.id, userId), eq(users.isPlatformAdmin, true)))
              .returning({ id: users.id });
            if (!cleared) return { ok: false, error: "Platform admin not found" };
            return { ok: true, id: userId };
          }

          // Portal-only account: remove it from Clerk too, before the commit.
          // A Clerk failure rolls the local delete back, so the admin still
          // sees the row and can retry. If Clerk deletes the account but the
          // commit then fails, the retry finds the account already gone (404)
          // and finishes the local delete.
          if (deleted.clerkUserId) {
            try {
              const client = await clerkClient();
              await client.users.deleteUser(deleted.clerkUserId);
            } catch (err) {
              if (!isClerkNotFound(err)) {
                throw new ClerkRemovalFailed({ ok: false, error: clerkErrorMessage(err) });
              }
            }
          } else {
            const revoked = await revokeClerkInvitations(deleted.email);
            if (!revoked.ok) throw new ClerkRemovalFailed(revoked);
          }
          accountDeleted = true;
          return { ok: true, id: userId };
        });
      } catch (err) {
        if (err instanceof ClerkRemovalFailed) return err.result;
        throw err;
      }
    },
    {
      audit: () => ({
        action: "platform.user.remove_admin",
        entityType: "user",
        entityId: userId,
        companyId: null,
        meta: { email, accountDeleted },
      }),
      paths: ["/platform/users"],
    },
  );
}

export async function resendPlatformAdminInvite(userId: string): Promise<ActionResult> {
  if (!uuidSchema.safeParse(userId).success) return { ok: false, error: "Invalid user" };

  return platformMutate(
    async ({ localUserId }) => {
      const [target] = await getDb()
        .select({ email: users.email, isPlatformAdmin: users.isPlatformAdmin, clerkUserId: users.clerkUserId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!target?.isPlatformAdmin) {
        return { ok: false, error: "Platform admin not found" };
      }
      if (target.clerkUserId) {
        return { ok: false, error: "This admin has already signed in." };
      }
      const sent = await resendClerkInvitation(target.email, { invitedByUserId: localUserId });
      if (!sent.ok) return sent;
      return { ok: true, id: userId };
    },
    {
      audit: {
        action: "platform.user.resend_invite",
        entityType: "user",
        entityId: userId,
        companyId: null,
      },
      paths: ["/platform/users"],
    },
  );
}

export type BulkJobResult = ActionResult & { succeeded?: number; failed?: number };

/** Retry or dismiss several inbound email jobs. Each job is attempted independently. */
export async function platformBulkInboundJobs(
  jobIds: string[],
  op: "retry" | "dismiss",
  reason?: string,
): Promise<BulkJobResult> {
  const parsed = jobIdsSchema.safeParse(jobIds);
  if (!parsed.success) return { ok: false, error: "Select between 1 and 100 jobs." };

  let succeeded = 0;
  let failed = 0;
  const result = await platformMutate(
    async () => {
      for (const id of parsed.data) {
        const r =
          op === "retry"
            ? await adminRetryInboundEmailJob(id)
            : await adminDismissInboundEmailJob(id, reason);
        if (r.ok) succeeded++;
        else failed++;
      }
      return { ok: true };
    },
    {
      audit: () => ({
        action: `platform.inbound_email.bulk_${op}`,
        entityType: "inbound_email_job",
        entityId: "bulk",
        companyId: null,
        meta: { jobIds: parsed.data, succeeded, failed, reason: reason?.trim() || undefined },
      }),
      paths: ["/platform/jobs", "/platform"],
    },
  );
  return result.ok ? { ...result, succeeded, failed } : result;
}

export async function platformBulkRetrySendJobs(jobIds: string[]): Promise<BulkJobResult> {
  const parsed = jobIdsSchema.safeParse(jobIds);
  if (!parsed.success) return { ok: false, error: "Select between 1 and 100 jobs." };

  let succeeded = 0;
  let failed = 0;
  const result = await platformMutate(
    async () => {
      for (const id of parsed.data) {
        const { result: r } = await retrySendJob(id);
        if (r.ok) succeeded++;
        else failed++;
      }
      return { ok: true };
    },
    {
      audit: () => ({
        action: "platform.send_job.bulk_retry",
        entityType: "send_job",
        entityId: "bulk",
        companyId: null,
        meta: { jobIds: parsed.data, succeeded, failed },
      }),
      paths: ["/platform/jobs", "/platform"],
    },
  );
  return result.ok ? { ...result, succeeded, failed } : result;
}

/** Manual trigger for the inbound email drain (same work as the cron route). */
export async function platformRunInboundDrain(): Promise<ActionResult> {
  return platformMutate(
    async () => {
      const drained = await drainInboundEmailJobs();
      await updatePlatformSettings({ lastCronInboundAt: new Date() });
      await logPlatformEvent({
        level: "info",
        source: "cron.inbound-email.manual",
        message: "Platform admin triggered inbound email drain",
        meta: { ...drained },
      });
      return { ok: true, id: "cron-inbound" };
    },
    {
      audit: {
        action: "platform.cron.inbound",
        entityType: "cron",
        entityId: "inbound-email",
        companyId: null,
      },
      paths: ["/platform/health", "/platform", "/platform/jobs"],
    },
  );
}
