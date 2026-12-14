import "server-only";
import { unstable_cache, updateTag } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companyMemberships, type EntityType } from "@/db/schema";
import type { DateFormat } from "@/lib/dates";
import { getDataOnboarding, type DataOnboardingView } from "@/lib/data-onboarding/queries";
import { offerFirstWin } from "@/lib/first-win/queries";

/** This person's Getting started flags for the company they have open. */
export interface GettingStartedFlags {
  /** They hid Getting started for themselves. */
  hidden: boolean;
}

export type GettingStarted =
  | { visible: false; hidden: boolean }
  | {
      visible: true;
      /** The first-step chooser is still on offer (a new company that hasn't settled it). */
      firstStepOpen: boolean;
      history: DataOnboardingView;
      /** The history checklist hasn't been put away for the company (finished ones stay until Done). */
      historyOpen: boolean;
    };

function membershipWhere(userId: string, companyId: string) {
  return and(eq(companyMemberships.userId, userId), eq(companyMemberships.companyId, companyId));
}

export async function getGettingStartedFlags(
  userId: string,
  companyId: string,
): Promise<GettingStartedFlags> {
  const [row] = await getDb()
    .select({
      hiddenAt: companyMemberships.gettingStartedHiddenAt,
    })
    .from(companyMemberships)
    .where(membershipWhere(userId, companyId))
    .limit(1);
  return { hidden: Boolean(row?.hiddenAt) };
}

/**
 * Whether the history checklist is on Getting started: until it is put away
 * for the company. A finished checklist stays, showing "Your history is in",
 * until someone presses Done, as the dashboard card did, so a link back to it
 * from a step's page still lands. Only the checklist's status decides, so it
 * changes only through the data-onboarding actions, which expire the cache.
 */
export function historyOpen(view: DataOnboardingView): boolean {
  return view.status !== "dismissed" && view.status !== "completed";
}

/**
 * What Getting started shows this person: the first step and the history
 * checklist, until they hide it or both are finished. Call it only for people
 * who can do the steps (accounts:write). The checklist is loaded only while
 * Getting started is not hidden, so people who have put it away pay nothing.
 */
export async function getGettingStarted(params: {
  userId: string;
  companyId: string;
  entityType: EntityType | null;
  fmt: DateFormat;
}): Promise<GettingStarted> {
  const { userId, companyId, entityType, fmt } = params;
  const flags = await getGettingStartedFlags(userId, companyId);
  if (flags.hidden) return { visible: false, hidden: true };
  const [firstStepOpen, history] = await Promise.all([
    offerFirstWin(companyId),
    getDataOnboarding(companyId, entityType, fmt),
  ]);
  const open = historyOpen(history);
  if (!firstStepOpen && !open) return { visible: false, hidden: false };
  return { visible: true, firstStepOpen, history, historyOpen: open };
}

/** The cache tag for a company's Getting started (see companyHasGettingStarted). */
export function gettingStartedTag(companyId: string): string {
  return `getting-started:${companyId}`;
}

/**
 * After a change to the first step or the checklist's status, so the menu item
 * shows it at once. Server Actions only (updateTag). Nothing else changes the
 * answer, apart from the first step's 30-day window closing.
 */
export function expireGettingStarted(companyId: string): void {
  updateTag(gettingStartedTag(companyId));
}

/**
 * Whether the company has anything for Getting started to show: the first
 * step, or a history checklist with steps left. It reads the checklist's facts
 * across the books, so it is cached per company, for a minute or until
 * expireGettingStarted: the app layout asks on every page, for the menu item.
 */
function companyHasGettingStarted(companyId: string, entityType: EntityType | null): Promise<boolean> {
  return unstable_cache(
    async (): Promise<boolean> => {
      const [firstStepOpen, history] = await Promise.all([
        offerFirstWin(companyId),
        getDataOnboarding(companyId, entityType, "iso"),
      ]);
      return firstStepOpen || historyOpen(history);
    },
    ["getting-started-open", companyId, entityType ?? "none"],
    { revalidate: 60, tags: [gettingStartedTag(companyId)] },
  )();
}

/**
 * Whether Getting started is in this person's menu. Cheap enough for every
 * page: their own hide is read fresh, so hiding takes effect at once, and the
 * company's part is cached (see companyHasGettingStarted). Call it only for
 * people who can do the steps (accounts:write).
 */
export async function isGettingStartedOpen(params: {
  userId: string;
  companyId: string;
  entityType: EntityType | null;
}): Promise<boolean> {
  const { hidden } = await getGettingStartedFlags(params.userId, params.companyId);
  if (hidden) return false;
  return companyHasGettingStarted(params.companyId, params.entityType);
}

/** Hide Getting started for this person, or bring it back (null). */
export async function setGettingStartedHidden(
  userId: string,
  companyId: string,
  hidden: boolean,
): Promise<void> {
  await getDb()
    .update(companyMemberships)
    .set({ gettingStartedHiddenAt: hidden ? new Date() : null })
    .where(membershipWhere(userId, companyId));
}
