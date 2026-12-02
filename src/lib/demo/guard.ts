import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies } from "@/db/schema";
import { hitRateLimit } from "@/lib/rate-limit";
import type { Permission } from "@/lib/roles";

/**
 * What a demo company can't do. A demo is shown to prospects and in pitches,
 * so nothing done inside it may reach a real person, HMRC, Stripe or a
 * login: those actions are refused with this message.
 */
export const DEMO_REFUSAL = "This isn't available in a demo company, so nothing was changed.";

/**
 * Permissions refused outright in a demo company: connecting to HMRC, a real
 * government login, and everything that talks to HMRC with it.
 */
export const DEMO_BLOCKED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(["tax:connect"]);

/** Whether the company is a demo company, whose records are made up. */
export async function isDemoCompany(companyId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ isDemo: companies.isDemo })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  return row?.isDemo === true;
}

/**
 * For actions refused in a demo company that don't map to a whole
 * permission: managing members (invitations reach real people; removing or
 * renaming changes Clerk accounts), deleting the company, Stripe, billing and
 * the receipts address.
 * Returns the refusal to hand back, or null when the action may go ahead.
 */
export function refuseInDemo(user: { isDemo: boolean }): { ok: false; error: string } | null {
  return user.isDemo ? { ok: false, error: DEMO_REFUSAL } : null;
}

/**
 * AI calls a demo company may make per hour. Demos are open to anyone who
 * signs up, so this caps what one visitor can spend; real companies are
 * limited by their plan instead.
 */
export const DEMO_AI_CALLS_PER_HOUR = 60;

/**
 * Whether this company may make another AI call now. Always true for a real
 * company; a demo company counts each call against DEMO_AI_CALLS_PER_HOUR.
 * When it says no, callers fall back to what they do without AI.
 */
export async function aiCallAllowed(companyId: string): Promise<boolean> {
  if (!(await isDemoCompany(companyId))) return true;
  const { allowed } = await hitRateLimit(`demo-ai:${companyId}`, {
    limit: DEMO_AI_CALLS_PER_HOUR,
    windowSeconds: 60 * 60,
  });
  return allowed;
}

/**
 * The reference a demo filing gets in place of HMRC's: DEMO- and twelve
 * digits from the submission's id, so nobody can take it for a real one.
 */
export function demoReference(submissionId: string): string {
  return `DEMO-${submissionId.replace(/[^0-9]/g, "").padEnd(12, "0").slice(0, 12)}`;
}
