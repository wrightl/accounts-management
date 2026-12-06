"use server";

import { revalidatePath } from "next/cache";
import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { ensureLocalUser } from "@/lib/users";
import {
  MENU_FEATURES,
  featureAppliesTo,
  featuresFromAnswers,
  featuresFromFormData,
  isMenuFeature,
  menuAnswersFromFormData,
  type MenuFeature,
} from "@/lib/menu/features";
import {
  getMenuState,
  setDismissedMenuSuggestions,
  setMenuFeatures,
} from "@/lib/menu/queries";
import type { ActionResult } from "@/actions/result";
import { uiLanguageSchema, uiViewSchema } from "@/lib/ui-prefs";
import { saveOwnUiPrefs } from "@/lib/ui-prefs.server";
import { NAV_GROUPS, aiOnlyFeatures } from "@/components/dashboard/nav";
import { aiGatewayConfigured } from "@/lib/ai/models";

/**
 * Menu choices are personal, like display settings: any member with a role can
 * change their own menu, even when the company is read-only.
 */
async function menuContext() {
  const authz = await requireActionPermission("workspace:read");
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) {
    return { ok: false as const, error: "Complete onboarding first." };
  }
  const localUserId = await ensureLocalUser(user);
  return {
    ok: true as const,
    companyId: user.companyId,
    entityType: user.entityType,
    localUserId,
  };
}

/** Every write goes through here, so sole traders never store limited-company pages. */
async function saveFeatures(
  ctx: { companyId: string; entityType: string | null; localUserId: string },
  requested: MenuFeature[],
  action: string,
  extraMeta: Record<string, unknown> = {},
  /** Another write that belongs with this one: it runs before the audit entry. */
  alsoSave?: () => Promise<unknown>,
): Promise<ActionResult> {
  const features = requested.filter((f) => featureAppliesTo(f, ctx.entityType));
  await setMenuFeatures(ctx.localUserId, ctx.companyId, features);
  await alsoSave?.();
  await writeAudit({
    companyId: ctx.companyId,
    actorUserId: ctx.localUserId,
    action,
    entityType: "user",
    entityId: ctx.localUserId,
    meta: { features, ...extraMeta },
  });
  revalidatePath("/", "layout");
  return { ok: true, id: ctx.localUserId };
}

/**
 * Save Settings → Menu and view: the ticked pages and, when the form sends
 * them, Simple view and everyday words.
 */
export async function updateMenuFeatures(formData: FormData): Promise<ActionResult> {
  const ctx = await menuContext();
  if (!ctx.ok) return ctx;

  const view = uiViewSchema.safeParse(formData.get("view") ?? undefined);
  const language = uiLanguageSchema.safeParse(formData.get("language") ?? undefined);
  if (formData.has("view") && !view.success) {
    return { ok: false, error: "Choose how much to show.", fieldErrors: { view: "Choose an option" } };
  }
  if (formData.has("language") && !language.success) {
    return { ok: false, error: "Choose which words to use.", fieldErrors: { language: "Choose an option" } };
  }

  const requested = featuresFromFormData(formData);
  if (!aiGatewayConfigured()) {
    // AI pages aren't on the form while AI is off: keep whether the person
    // shows them, for when it's back. Null means they showed everything.
    const { enabled } = await getMenuState(ctx.localUserId, ctx.companyId);
    requested.push(
      ...aiOnlyFeatures(NAV_GROUPS).filter((f) => enabled === null || enabled.includes(f)),
    );
  }
  const prefs = {
    ...(view.success ? { view: view.data } : {}),
    ...(language.success ? { language: language.data } : {}),
  };
  // The view settings save after the menu and before the audit entry, so the
  // log only records settings that were saved. They are separate writes: if
  // the second fails, the menu stays saved and the person sees an error.
  return saveFeatures(
    ctx,
    requested,
    "user.menu.update",
    prefs,
    view.success || language.success ? () => saveOwnUiPrefs(ctx.localUserId, prefs) : undefined,
  );
}

/**
 * The dashboard card only asks people who never chose. A stale card (another
 * tab, a double submit) must not overwrite a menu chosen since.
 */
async function hasChosenMenu(ctx: { companyId: string; localUserId: string }) {
  return (await getMenuState(ctx.localUserId, ctx.companyId)).enabled !== null;
}

/** Set the menu from the yes/no questions, for people who skipped onboarding. */
export async function answerMenuQuestions(formData: FormData): Promise<ActionResult> {
  const ctx = await menuContext();
  if (!ctx.ok) return ctx;
  if (await hasChosenMenu(ctx)) return { ok: true, id: ctx.localUserId };
  return saveFeatures(
    ctx,
    featuresFromAnswers(menuAnswersFromFormData(formData), ctx.entityType),
    "user.menu.answer",
  );
}

/**
 * Keep every page but record that this person has chosen, so the questions
 * stop showing and menu suggestions can start.
 */
export async function skipMenuQuestions(): Promise<ActionResult> {
  const ctx = await menuContext();
  if (!ctx.ok) return ctx;
  if (await hasChosenMenu(ctx)) return { ok: true, id: ctx.localUserId };
  return saveFeatures(ctx, [...MENU_FEATURES], "user.menu.skip");
}

/** Add items to the menu (from search or a suggestion), keeping the rest. */
export async function addMenuFeatures(features: string[]): Promise<ActionResult> {
  const ctx = await menuContext();
  if (!ctx.ok) return ctx;
  const adding = features.filter(isMenuFeature);
  if (adding.length === 0) return { ok: false, error: "Nothing to add." };

  const { enabled } = await getMenuState(ctx.localUserId, ctx.companyId);
  // Null already shows everything, so there is nothing to add.
  if (enabled === null) return { ok: true, id: ctx.localUserId };
  const next = new Set([...enabled, ...adding]);
  return saveFeatures(
    ctx,
    MENU_FEATURES.filter((f) => next.has(f)),
    "user.menu.add",
  );
}

/** Stop offering a menu suggestion. */
export async function dismissMenuSuggestion(id: string): Promise<ActionResult> {
  const ctx = await menuContext();
  if (!ctx.ok) return ctx;
  const { dismissed } = await getMenuState(ctx.localUserId, ctx.companyId);
  if (!dismissed.includes(id)) {
    await setDismissedMenuSuggestions(ctx.localUserId, ctx.companyId, [
      ...dismissed,
      id,
    ]);
  }
  revalidatePath("/dashboard");
  return { ok: true, id: ctx.localUserId };
}
