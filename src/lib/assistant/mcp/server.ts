import "server-only";
import { createHash } from "node:crypto";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import { writeAudit } from "@/lib/audit";
import { todayIsoDate } from "@/lib/dates";
import { can, roleLabel } from "@/lib/roles";
import { ASSISTANT_TOOLS } from "@/lib/assistant/tools/catalog";
import { STARTER_PROMPTS } from "@/lib/assistant/prompts";
import { DRAFT_TOOLS } from "@/lib/assistant/tools/drafts";
import type { AssistantDraftTool, AssistantTool } from "@/lib/assistant/tools/define";
import { checkCompanyWritable } from "@/lib/mutate";
import {
  DAILY_TOOL_CALL_LIMIT,
  MCP_RATE_LIMITS,
  chooseCompany,
  claimToolCall,
  noCompanyMessage,
  readableCompanies,
  claimDraftRequest,
  finishDraftRequest,
  type AssistantCompany,
  type AssistantPerson,
} from "./access";
import { hitRateLimit } from "@/lib/rate-limit";

export type AssistantServerContext = {
  person: AssistantPerson;
  oauthClientId: string;
  /** The app's origin, for links back to the screen behind each answer. */
  origin: string;
  /** The person has let this connected assistant create drafts, in Settings. */
  allowDrafts: boolean;
};

const INSTRUCTIONS = `Alfa is an accounting app for UK small businesses. These tools read one company's own books.
Use only figures the tools return; never make up or estimate a number. Say which dates you used, and write dates like 3 Nov 2026.
Calendar quarters: Q1 is January to March, unless the person says financial quarter (company_overview gives the financial year).
Write in plain UK English. Put the figure first, keep answers short, and explain any accounting word in a few plain words the first time you use it.
Each result has an openInAlfa link to the screen showing the same figures; offer it when someone may want to check.
Read tools can't change the books. Where offered, create_draft_invoice, create_draft_quote, create_draft_expense and create_draft_reimbursement only make drafts for the person to review in Alfa, create_client adds a client, and categorise_bank_payments sets categories the person accepted from suggest_bank_categories: nothing is sent, paid or approved. Before calling any of these, show the person exactly what you'll do and wait for them to say yes. Afterwards, give them the openInAlfa link.
Credit notes and director's loan entries can't be made through an assistant: they're final once saved, so the person adds them in Alfa itself.
Don't give tax or legal advice beyond the figures.`;

function text(message: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: message }], ...(isError ? { isError: true } : {}) };
}

/** Every tool takes an optional company, for people who hold a role in more than one. */
function withCompany(schema: z.ZodType, multiCompany: boolean): z.ZodType {
  if (!multiCompany || !(schema instanceof z.ZodObject)) return schema;
  return schema.extend({
    company: z.string().max(200).optional().describe("Company name or id; defaults to the current one"),
  });
}

/**
 * Build the MCP server for one request, showing only what this person could
 * open in Alfa. Tools are the union across their readable companies; each
 * call re-checks the role for the company it's about.
 */
export function createAssistantServer(context: AssistantServerContext): McpServer {
  const { person, allowDrafts } = context;
  const readable = readableCompanies(person);
  const server = new McpServer(
    { name: "alfa", title: "Alfa", version: "1.0.0" },
    {
      instructions: readable.length
        ? INSTRUCTIONS
        : `${INSTRUCTIONS}\n\nRight now: ${noCompanyMessage(person)}`,
    },
  );
  const multiCompany = person.companies.length > 1;

  server.registerTool(
    "list_my_companies",
    {
      title: "My companies",
      description:
        "The companies this person can see in Alfa, their role in each, and whether AI assistant access is on. Call this first if unsure which company is meant.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () =>
      text(
        JSON.stringify({
          today: todayIsoDate(),
          current: person.companies.find((c) => c.id === person.currentCompanyId)?.name ?? null,
          companies: person.companies.map((c) => ({
            name: c.name,
            id: c.id,
            role: roleLabel(c.role),
            kind: c.isLtd ? "Limited company" : "Sole trader",
            assistantAccess: c.suspended ? "suspended" : c.enabled ? "on" : "off (an admin can turn it on in Settings)",
          })),
        }),
      ),
  );

  const offered = ASSISTANT_TOOLS.filter((t) =>
    readable.some((c) => can(c.role, t.permission) && (c.isLtd || !t.ltdOnly)),
  );
  for (const tool of offered) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: withCompany(tool.inputSchema, multiCompany),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (args: unknown) => runTool(tool, args, context),
    );
  }

  // Drafts need the role in Alfa and the person's say-so for this assistant.
  const drafts = allowDrafts
    ? DRAFT_TOOLS.filter((t) => readable.some((c) => can(c.role, t.permission)))
    : [];
  for (const tool of drafts) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: withCompany(tool.inputSchema, multiCompany),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async (args: unknown) => runTool(tool, args, context),
    );
  }

  for (const p of STARTER_PROMPTS) {
    if ([...offered, ...drafts].some((t) => t.name === p.needs)) {
      server.registerPrompt(p.name, { title: p.title }, () => ({
        messages: [{ role: "user", content: { type: "text", text: p.text } }],
      }));
    }
  }

  return server;
}

function isDraftTool(tool: AssistantTool | AssistantDraftTool): tool is AssistantDraftTool {
  return DRAFT_TOOLS.includes(tool as AssistantDraftTool);
}

async function runTool(
  tool: AssistantTool | AssistantDraftTool,
  args: unknown,
  context: AssistantServerContext,
): Promise<CallToolResult> {
  const { person, oauthClientId, origin } = context;
  const { company: named, ...input } = (args ?? {}) as Record<string, unknown> & { company?: string };
  const choice = chooseCompany(person, named);
  if (!choice.ok) return text(choice.message, true);
  const company = choice.company;
  const ltdOnly = "ltdOnly" in tool && tool.ltdOnly === true;

  if (!can(company.role, tool.permission) || (ltdOnly && !company.isLtd)) {
    return text(
      ltdOnly && !company.isLtd
        ? `${company.name} is a sole trader, so this doesn't apply.`
        : `As ${roleLabel(company.role).toLowerCase()} for ${company.name}, you can't do this in Alfa, so your assistant can't either.`,
      true,
    );
  }
  if (isDraftTool(tool)) return runDraftTool(tool, input, company, context);

  if (!(await withinBurstLimit(person.localUserId, oauthClientId))) return burstLimitReached();
  if (!(await claimToolCall({ companyId: company.id, localUserId: person.localUserId, tool: tool.name, oauthClientId }))) {
    return limitReached(company.name);
  }
  const sources: string[] = [];
  const result = await tool.execute(
    { companyId: company.id, recordScope: recordScopeFor(company.role), sources },
    input,
  );
  const ownLink =
    result && typeof result === "object" && "openInAlfa" in result && typeof result.openInAlfa === "string"
      ? result.openInAlfa
      : null;
  const href = ownLink ?? tool.href;
  return text(
    JSON.stringify({
      company: company.name,
      basedOn: [...new Set(sources)],
      result,
      ...(href ? { openInAlfa: new URL(href, origin).toString() } : {}),
    }),
  );
}

/** Count a tool call against this person's assistant's short-window limit. */
async function withinBurstLimit(localUserId: string, oauthClientId: string): Promise<boolean> {
  const { allowed } = await hitRateLimit(
    `mcp:tool:${localUserId}:${oauthClientId}`,
    MCP_RATE_LIMITS.toolCallsPerConnection,
  );
  return allowed;
}

function burstLimitReached(): CallToolResult {
  return text(
    `Too many look-ups in a short time (the limit is ${MCP_RATE_LIMITS.toolCallsPerConnection.limit} a minute). Wait a minute and try again.`,
    true,
  );
}

function limitReached(companyName: string): CallToolResult {
  return text(
    `${companyName} has reached today's limit of ${DAILY_TOOL_CALL_LIMIT} assistant look-ups. It resets at midnight UK time; everything is still in Alfa.`,
    true,
  );
}

/**
 * Create a draft, once. Calls with the same tool, company, person and details
 * within a few minutes share one draft, whether they're retries or arrive
 * together, so an assistant can't leave duplicates behind.
 */
async function runDraftTool(
  tool: AssistantDraftTool,
  input: Record<string, unknown>,
  company: AssistantCompany,
  { person, oauthClientId, origin, allowDrafts }: AssistantServerContext,
): Promise<CallToolResult> {
  if (!allowDrafts) {
    return text(
      "Drafts are turned off for this assistant. You can allow them in Alfa under Settings, AI assistant.",
      true,
    );
  }
  const writable = await checkCompanyWritable(company.id);
  if (!writable.ok) return text(writable.error, true);

  const requestKey = createHash("sha256")
    .update(JSON.stringify({ tool: tool.name, companyId: company.id, input }))
    .digest("hex");
  const owner = { companyId: company.id, localUserId: person.localUserId };
  const claim = await claimDraftRequest({ ...owner, requestKey });
  if (claim.kind === "done") {
    return text(
      JSON.stringify({
        company: company.name,
        alreadyCreated: "This was created a moment ago, so nothing new was made.",
        openInAlfa: new URL(tool.href(claim.entityId), origin).toString(),
      }),
    );
  }
  if (claim.kind === "in_progress") {
    return text("This is already being created. Check Alfa in a moment rather than trying again.", true);
  }

  if (!(await withinBurstLimit(person.localUserId, oauthClientId))) {
    await finishDraftRequest(company.id, claim.claimId, null);
    return burstLimitReached();
  }
  if (!(await claimToolCall({ ...owner, tool: tool.name, oauthClientId }))) {
    await finishDraftRequest(company.id, claim.claimId, null);
    return limitReached(company.name);
  }
  // If this throws, the record may already exist, so the claim is kept and
  // simply expires after the retry window rather than inviting a duplicate.
  const result = await tool.execute(owner, input);
  await finishDraftRequest(company.id, claim.claimId, result.ok ? (result.id ?? null) : null);
  if (!result.ok) return text(`Nothing was created. ${result.error}`, true);
  await writeAudit({
    companyId: company.id,
    actorUserId: person.localUserId,
    action: tool.audit.action,
    entityType: tool.audit.entityType,
    entityId: result.id,
    meta: { ...result.auditMeta, via: "assistant", requestKey },
  });
  return text(
    JSON.stringify({
      company: company.name,
      created: result.draft,
      openInAlfa: new URL(tool.href(result.id), origin).toString(),
    }),
  );
}
