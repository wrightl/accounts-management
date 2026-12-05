"use server";

import { requireActionPermission } from "@/lib/auth";
import { mutate, mutateWide } from "@/lib/mutate";
import { askBookkeeperFor, type AnswerResult } from "@/lib/bookkeeper/ask";
import {
  acceptCategorySuggestionsFor,
  acceptReceiptMatchFor,
  dismissCategorySuggestionsFor,
  findBookkeeperSuggestions,
} from "@/lib/bookkeeper/review";
import { tellAlfaFor, tellToolsFor, type TellResult } from "@/lib/bookkeeper/tell";
import { runDraftOnce } from "@/lib/assistant/run-draft";
import type { ActionResult } from "@/actions/result";

const PATHS = ["/bookkeeper", "/transactions", "/spending"];

export async function runBookkeeperSuggestions(): Promise<
  ActionResult & {
    categories?: { fromHistory: number; fromAi: number };
    receipts?: number;
    aiUnavailable?: boolean;
  }
> {
  return mutateWide("accounts:write", findBookkeeperSuggestions, { paths: PATHS });
}

/** Accept category suggestions: each becomes the row's category (and teaches future ones). */
export async function acceptCategorySuggestions(ids: string[]): Promise<ActionResult> {
  return mutate("accounts:write", (ctx) => acceptCategorySuggestionsFor(ctx, ids), {
    paths: PATHS,
  });
}

/** Dismiss suggestions; those rows won't be suggested again. */
export async function dismissCategorySuggestions(ids: string[]): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    ({ companyId }) => dismissCategorySuggestionsFor(companyId, ids),
    { paths: PATHS },
  );
}

/**
 * Accept an AI receipt match. With `useBankAmount`, the expense takes the
 * amount the bank actually charged (VAT is recalculated at its rate).
 */
export async function acceptReceiptMatch(
  matchId: string,
  useBankAmount: boolean,
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    ({ companyId }) => acceptReceiptMatchFor(companyId, matchId, useBankAmount),
    {
      audit: {
        action: "ai.accept_receipt_match",
        entityType: "reconciliation_match",
        meta: { useBankAmount },
      },
      paths: [...PATHS, "/expenses"],
    },
  );
}

/** Answer a question about the books. Read-only; limited per company per day. */
export async function askBookkeeper(question: string): Promise<AnswerResult> {
  const authz = await requireActionPermission("reports:read");
  if (!authz.ok) return authz;
  const companyId = authz.user.companyId;
  if (!companyId) return { ok: false, error: "Complete onboarding first." };
  return askBookkeeperFor(
    { companyId, localUserId: authz.user.localUserId ?? null, role: authz.user.role },
    question,
  );
}

/**
 * Tell Alfa what happened and get back what it would record. Nothing is
 * created here: each proposal is confirmed separately. Shares the daily limit
 * with questions.
 */
export async function tellAlfa(text: string): Promise<TellResult> {
  const authz = await requireActionPermission("accounts:write");
  if (!authz.ok) return authz;
  const companyId = authz.user.companyId;
  if (!companyId) return { ok: false, error: "Complete onboarding first." };
  return tellAlfaFor(
    { companyId, localUserId: authz.user.localUserId ?? null, role: authz.user.role },
    text,
  );
}

export type ConfirmTellResult =
  | { ok: true; href: string; message: string }
  | { ok: false; error: string };

/**
 * Create one thing Alfa proposed, once the person has checked it. The input
 * is checked again here against the tool's own rules and the person's role,
 * as it came back from the browser. Pressing twice makes one record.
 */
export async function confirmTellAlfa(proposal: {
  tool: string;
  input: Record<string, unknown>;
}): Promise<ConfirmTellResult> {
  return mutateWide(
    "accounts:write",
    async (ctx): Promise<ConfirmTellResult> => {
      const tool = tellToolsFor(ctx.session.role).find((t) => t.name === proposal.tool);
      if (!tool) return { ok: false, error: "Your role can't add this." };
      const parsed = tool.inputSchema.safeParse(proposal.input);
      if (!parsed.success) return { ok: false, error: "Some details didn't look right. Tell Alfa again." };
      const run = await runDraftOnce({
        tool,
        input: parsed.data as Record<string, unknown>,
        companyId: ctx.companyId,
        localUserId: ctx.localUserId,
        via: "tell_alfa",
      });
      if (run.kind === "error") return { ok: false, error: run.message };
      if (run.kind === "already") {
        return { ok: true, href: tool.href(run.entityId), message: "Already created a moment ago." };
      }
      const status = run.result.draft.status;
      return {
        ok: true,
        href: tool.href(run.result.id),
        message: typeof status === "string" ? status : "Created. Check it in Alfa before you send it.",
      };
    },
    { paths: [...PATHS, "/invoices", "/quotes", "/expenses", "/clients"] },
  );
}
