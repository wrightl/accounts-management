import "server-only";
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
      /** The history checklist still has something to do and wasn't put away for the company. */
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

/** Whether the history checklist still has something for Getting started to show. */
export function historyOpen(view: DataOnboardingView): boolean {
  if (view.status === "dismissed" || view.status === "completed") return false;
  return !view.checklist.complete;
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
