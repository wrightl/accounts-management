"use server";

import { aiGatewayConfigured } from "@/lib/ai/models";
import { allowed, requireActionPermission } from "@/lib/auth";
import { getDateFormat } from "@/lib/date-format.server";
import { isFigureId, type FigureExplanation } from "@/lib/explain/figure-ids";
import { FigureNotAvailableError, explainFigure, figurePermission } from "@/lib/explain/figures";
import { reportError } from "@/lib/errors/report";

export type ExplainFigureResult =
  | { ok: true; explanation: FigureExplanation; askAvailable: boolean }
  | { ok: false; error: string };

/**
 * "Where did this number come from?" for one figure on screen. Read-only:
 * it runs the same queries as the figure, with the permission of the screen
 * that shows it.
 */
export async function explainFigureAction(
  figureId: unknown,
  period?: unknown,
): Promise<ExplainFigureResult> {
  if (!isFigureId(figureId)) return { ok: false, error: "We don't know that figure." };
  const authz = await requireActionPermission(figurePermission(figureId));
  if (!authz.ok) return authz;
  const { user } = authz;
  if (!user.companyId) return { ok: false, error: "Complete onboarding first." };
  try {
    const explanation = await explainFigure(user.companyId, figureId, {
      period: typeof period === "string" ? period.slice(0, 40) : null,
      dateFormat: await getDateFormat(),
    });
    // The Ask box needs AI and the same permission as the bookkeeper page.
    const askAvailable = aiGatewayConfigured() && allowed(user, "reports:read");
    return { ok: true, explanation, askAvailable };
  } catch (err) {
    if (err instanceof FigureNotAvailableError) return { ok: false, error: err.message };
    void reportError({
      source: "explain.figure",
      error: err,
      companyId: user.companyId,
      actorUserId: user.localUserId,
    });
    return { ok: false, error: "We couldn't work this out just now. Try again in a moment." };
  }
}
