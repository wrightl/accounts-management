import "server-only";
import { createHash } from "node:crypto";
import { writeAudit } from "@/lib/audit";
import { claimDraftRequest, finishDraftRequest } from "@/lib/assistant/mcp/access";
import type { AssistantDraftTool, DraftResult } from "@/lib/assistant/tools/define";
import { checkCompanyWritable } from "@/lib/mutate";

export type DraftRun =
  | { kind: "created"; result: Extract<DraftResult, { ok: true }> }
  /** The same request made a moment ago already created this. */
  | { kind: "already"; entityId: string }
  | { kind: "error"; message: string };

/**
 * Run a draft tool for one person, once. Calls with the same tool, company,
 * person and details within a few minutes share one result, whether they're
 * retries or arrive together, so nothing is left behind twice. Writes the
 * audit entry, saying where the request came from. `gate` runs once the
 * request is claimed, for limits the caller applies; a message it returns
 * stops the run and frees the claim.
 */
export async function runDraftOnce(params: {
  tool: AssistantDraftTool;
  input: Record<string, unknown>;
  companyId: string;
  localUserId: string;
  via: "assistant" | "tell_alfa" | "first_win";
  gate?: () => Promise<string | null>;
}): Promise<DraftRun> {
  const { tool, input, companyId, localUserId, via, gate } = params;
  const writable = await checkCompanyWritable(companyId);
  if (!writable.ok) return { kind: "error", message: writable.error };

  const requestKey = createHash("sha256")
    .update(JSON.stringify({ tool: tool.name, companyId, input }))
    .digest("hex");
  const owner = { companyId, localUserId };
  const claim = await claimDraftRequest({ ...owner, requestKey });
  if (claim.kind === "done") return { kind: "already", entityId: claim.entityId };
  if (claim.kind === "in_progress") {
    return { kind: "error", message: "This is already being created. Check Alfa in a moment rather than trying again." };
  }

  const stopped = gate ? await gate() : null;
  if (stopped) {
    await finishDraftRequest(companyId, claim.claimId, null);
    return { kind: "error", message: stopped };
  }
  // If this throws, the record may already exist, so the claim is kept and
  // simply expires after the retry window rather than inviting a duplicate.
  const result = await tool.execute(owner, input);
  await finishDraftRequest(companyId, claim.claimId, result.ok ? (result.id ?? null) : null);
  if (!result.ok) return { kind: "error", message: `Nothing was created. ${result.error}` };
  await writeAudit({
    companyId,
    actorUserId: localUserId,
    action: tool.audit.action,
    entityType: tool.audit.entityType,
    entityId: result.id,
    meta: { ...result.auditMeta, via, requestKey },
  });
  return { kind: "created", result };
}
