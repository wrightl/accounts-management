"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { dataOnboarding, type DataOnboardingOverride } from "@/db/schema";
import { parseIsoDate, todayIsoDate } from "@/lib/dates";
import { getDataOnboarding } from "@/lib/data-onboarding/queries";
import { isStepId } from "@/lib/data-onboarding/steps";
import { expireGettingStarted } from "@/lib/getting-started/queries";
import { mutate } from "@/lib/mutate";
import { FORM_FIELD_ERROR_SUMMARY } from "@/lib/validation/field-errors";
import type { ActionResult } from "@/actions/result";

const OVERRIDE_STATES: readonly DataOnboardingOverride["state"][] = [
  "done",
  "skipped",
  "not_applicable",
];

/** Audited against the company (each action returns its id), and refresh where the checklist shows. */
function after(action: string, meta?: Record<string, unknown>) {
  return {
    audit: { action, entityType: "company", meta },
    paths: ["/welcome", "/settings"],
  };
}

/** Insert the company's row if it has none, then apply `set` to it. */
async function upsert(companyId: string, set: Partial<typeof dataOnboarding.$inferInsert>) {
  await getDb()
    .insert(dataOnboarding)
    .values({ companyId, ...set })
    .onConflictDoUpdate({
      target: dataOnboarding.companyId,
      set: { ...set, updatedAt: new Date() },
    });
  expireGettingStarted(companyId);
}

/** Start the checklist. */
export async function startDataOnboarding(): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      await upsert(companyId, { status: "active", pausedAt: null, completedAt: null });
      return { ok: true, id: companyId };
    },
    after("data_onboarding.start"),
  );
}

/**
 * "Done" on a finished checklist: put it away for the company, so it leaves
 * Getting started. Only a checklist that is under way and has every step
 * resolved; one that was never started stays unstarted (no row is created).
 */
export async function finishDataOnboarding(): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId, entityType }) => {
      // Steps are worked out from the books, so this can't be part of the update. A step
      // only comes undone if records are deleted, and the update below still needs a
      // checklist under way.
      const view = await getDataOnboarding(companyId, entityType, "iso");
      if (!view.checklist.complete) {
        return { ok: false, error: "There are still steps to do on the checklist." };
      }
      await getDb()
        .update(dataOnboarding)
        .set({ status: "completed", completedAt: new Date(), pausedAt: null, updatedAt: new Date() })
        .where(
          and(
            eq(dataOnboarding.companyId, companyId),
            inArray(dataOnboarding.status, ["active", "paused"]),
          ),
        );
      expireGettingStarted(companyId);
      return { ok: true, id: companyId };
    },
    after("data_onboarding.finish"),
  );
}

/** The first day the company's records in Alfa should cover. */
export async function setRecordsStartDate(formData: FormData): Promise<ActionResult> {
  const raw = String(formData.get("recordsStartDate") ?? "").trim();
  const date = parseIsoDate(raw);
  const error = !date
    ? "Enter a valid date"
    : date > todayIsoDate()
      ? "Choose today or an earlier date"
      : null;
  if (error || !date) {
    return {
      ok: false,
      error: FORM_FIELD_ERROR_SUMMARY,
      fieldErrors: { recordsStartDate: error ?? "Enter a valid date" },
    };
  }
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      await upsert(companyId, { recordsStartDate: date });
      return { ok: true, id: companyId };
    },
    after("data_onboarding.start_date", { recordsStartDate: date }),
  );
}

/** Mark a step done, skipped or not applicable by hand; null reopens it. */
export async function setStepOverride(
  stepId: string,
  state: DataOnboardingOverride["state"] | null,
): Promise<ActionResult> {
  if (!isStepId(stepId)) return { ok: false, error: "Unknown step." };
  if (state !== null && !OVERRIDE_STATES.includes(state)) {
    return { ok: false, error: "Unknown choice." };
  }
  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const override: DataOnboardingOverride | null = state
        ? { state, at: new Date().toISOString(), byUserId: localUserId }
        : null;
      // Changed in the statement, so two people ticking different steps don't overwrite each other.
      const overrides = override
        ? sql`${dataOnboarding.overrides} || jsonb_build_object(${stepId}::text, ${JSON.stringify(override)}::jsonb)`
        : sql`${dataOnboarding.overrides} - ${stepId}::text`;
      const updated = await getDb()
        .update(dataOnboarding)
        .set({ overrides, updatedAt: new Date() })
        .where(eq(dataOnboarding.companyId, companyId))
        .returning({ companyId: dataOnboarding.companyId });
      if (updated.length === 0) return { ok: false, error: "Start the checklist first." };
      expireGettingStarted(companyId);
      return { ok: true, id: companyId };
    },
    after("data_onboarding.step", { stepId, state }),
  );
}

/** Remember the step someone opened, so Continue takes them back to it. */
export async function markStepVisited(stepId: string): Promise<ActionResult> {
  if (!isStepId(stepId)) return { ok: false, error: "Unknown step." };
  return mutate("accounts:write", async ({ companyId }) => {
    await getDb()
      .update(dataOnboarding)
      .set({ lastStepId: stepId, updatedAt: new Date() })
      .where(eq(dataOnboarding.companyId, companyId));
    return { ok: true, id: companyId };
  });
}
