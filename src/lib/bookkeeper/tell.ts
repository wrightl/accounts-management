import "server-only";
import { generateText, isStepCount, tool, type ToolSet } from "ai";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, bankTransactions, companies } from "@/db/schema";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import { toAiSdkTools } from "@/lib/assistant/tools/ai-sdk";
import { assistantToolsFor } from "@/lib/assistant/tools/catalog";
import { DRAFT_TOOLS } from "@/lib/assistant/tools/drafts";
import type { AssistantDraftTool } from "@/lib/assistant/tools/define";
import { claimAiQuestion, DAILY_QUESTION_LIMIT, QUESTION_MAX_LENGTH, settleAiQuestion } from "@/lib/bookkeeper/ask";
import { formatIsoDateUk, todayIsoDate } from "@/lib/dates";
import { formatGBP } from "@/lib/money";
import { getAssistantModel } from "@/lib/platform-settings";
import { can, type Role } from "@/lib/roles";
import { rowOfCompany } from "@/lib/tenant-scope";

/** Most things Alfa puts forward from one message, so each gets a proper look. */
export const MAX_PROPOSALS = 5;

/** Something Alfa would create, shown to the person before anything is made. */
export type Proposal = {
  tool: string;
  title: string;
  fields: Array<{ label: string; value: string }>;
  /** The tool's input, exactly as it will be created on Create draft. */
  input: Record<string, unknown>;
};

export type TellResult =
  | { ok: true; message: string; proposals: Proposal[] }
  | { ok: false; error: string };

/** The draft tools this role may use, the same ones a connected assistant gets. */
export function tellToolsFor(role: Role | null | undefined): AssistantDraftTool[] {
  return DRAFT_TOOLS.filter((t) => can(role, t.permission));
}

/**
 * Turn what the person says into drafts to confirm. The model may look things
 * up with the read tools, but its draft tools only record what it would make:
 * nothing is created here. Each proposal is checked against the tool's own
 * input rules before it's shown.
 */
export async function proposeFromText(
  ctx: { companyId: string; role: Role },
  text: string,
): Promise<{ message: string; proposals: Proposal[] }> {
  const { companyId, role } = ctx;
  const [company] = await getDb()
    .select({
      name: companies.name,
      entityType: companies.entityType,
      vatRegistered: companies.vatRegistered,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!company) return { message: "Company not found.", proposals: [] };

  const isLtd = company.entityType === "limited_company";
  const proposed: Array<{ tool: AssistantDraftTool; input: Record<string, unknown> }> = [];
  const proposers: ToolSet = Object.fromEntries(
    tellToolsFor(role).map((t) => [
      t.name,
      tool({
        description: `${t.description} Here this only puts it forward: the person sees it and decides.`,
        inputSchema: t.inputSchema,
        execute: async (input) => {
          if (proposed.length >= MAX_PROPOSALS) {
            return { proposed: false, note: `Only ${MAX_PROPOSALS} at a time. Tell the person to send the rest separately.` };
          }
          const parsed = t.inputSchema.safeParse(input);
          if (!parsed.success) {
            return { proposed: false, note: `Not put forward: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
          }
          proposed.push({ tool: t, input: parsed.data as Record<string, unknown> });
          return { proposed: true, note: "Shown to the person to check. Nothing has been created." };
        },
      }),
    ]),
  );
  const readers = toAiSdkTools(assistantToolsFor({ role, isLtd }), {
    companyId,
    recordScope: recordScopeFor(role),
    sources: [],
  });

  const today = todayIsoDate();
  const { text: reply } = await generateText({
    model: await getAssistantModel(),
    tools: { ...readers, ...proposers },
    stopWhen: isStepCount(6),
    instructions: `You are the bookkeeping assistant in Alfa, an accounting app for UK small businesses, working for ${company.name}.
The person tells you about something that happened, such as a payment, a sale or a new client. Put forward what to record using the create_ and categorise_ tools. Calling one doesn't create anything: the person sees each one and decides.
Today is ${today}. The company is ${isLtd ? "a limited company" : "a sole trader"}${company.vatRegistered ? " and VAT registered" : ""}.
Use read tools such as list_clients and suggest_bank_categories to check names and ids. Use a client's name exactly as list_clients gives it.
Never guess something you weren't told and can't look up, such as who an invoice is for or how much it was. Instead, ask one short question and put nothing forward.
If they paid with their own money and want it back, use create_draft_reimbursement. Work out dates such as "yesterday" from today's date.
Credit notes and director's loan entries can't be made here: say they're added in Alfa itself.
Reply in plain UK English, in one or two short sentences, saying what you've put forward for them to check. Never say anything has been created, sent or paid.`,
    prompt: text,
  });

  const proposals = await Promise.all(proposed.map((p) => describeProposal(companyId, p.tool, p.input)));
  const message =
    reply.trim() ||
    (proposals.length > 0 ? "Here's what I'd record. Check each one before it's made." : "I couldn't tell what to record from that. Try saying what happened, who with and how much.");
  return { message, proposals };
}

/**
 * Check, run and record one Tell Alfa message. It takes one of the same
 * daily AI questions as asking, claimed before the model is called.
 */
export async function tellAlfaFor(
  ctx: { companyId: string; localUserId: string | null; role: Role },
  text: string,
): Promise<TellResult> {
  const { companyId } = ctx;
  const trimmed = text.trim();
  if (trimmed.length < 3) return { ok: false, error: "Say what happened first." };
  if (trimmed.length > QUESTION_MAX_LENGTH) {
    return { ok: false, error: `Keep it under ${QUESTION_MAX_LENGTH} characters.` };
  }
  if (tellToolsFor(ctx.role).length === 0) {
    return { ok: false, error: "Your role can't add records, so Tell Alfa isn't available." };
  }
  if (!aiGatewayConfigured()) return { ok: false, error: "AI isn't set up on this deployment yet." };
  const claimId = await claimAiQuestion({
    companyId,
    actorUserId: ctx.localUserId,
    action: "ai.tell",
    meta: { text: trimmed, pending: true },
  });
  if (!claimId) {
    return {
      ok: false,
      error: `Your company has used its ${DAILY_QUESTION_LIMIT} AI questions for today. Try again tomorrow, or add it in Alfa yourself.`,
    };
  }

  let result: TellResult;
  let failed = false;
  try {
    result = { ok: true, ...(await proposeFromText(ctx, trimmed)) };
  } catch (e) {
    console.error("[tell-alfa] proposal failed", e);
    failed = true;
    result = { ok: false, error: "Couldn't work that out just now. Try again in a moment." };
  }
  await settleAiQuestion({
    companyId,
    claimId,
    failedAction: failed ? "ai.tell_failed" : undefined,
    meta: {
      text: trimmed,
      ok: result.ok,
      proposed: result.ok ? result.proposals.map((p) => p.tool) : [],
    },
  });
  return result;
}

function money(amount: unknown, currency?: unknown): string {
  const value = typeof amount === "number" ? amount : 0;
  if (typeof currency === "string" && currency && currency !== "GBP") {
    return `${value.toFixed(2)} ${currency}`;
  }
  return formatGBP(Math.round(value * 100));
}

function day(value: unknown, fallback: string): string {
  return (typeof value === "string" && formatIsoDateUk(value)) || fallback;
}

function vatLabel(line: { taxCode?: unknown; vatRate?: unknown }): string {
  if (typeof line.taxCode === "string") return line.taxCode.replace(/_/g, " ");
  if (typeof line.vatRate === "number") return `VAT ${line.vatRate}%`;
  return "your usual VAT";
}

type Line = { description?: unknown; quantity?: unknown; unitPrice?: unknown; taxCode?: unknown; vatRate?: unknown };

function lineFields(lines: unknown, currency: unknown): Array<{ label: string; value: string }> {
  const list = Array.isArray(lines) ? (lines as Line[]) : [];
  const fields = list.map((l, i) => ({
    label: list.length === 1 ? "Line" : `Line ${i + 1}`,
    value: `${String(l.description ?? "")}: ${Number(l.quantity ?? 1)} × ${money(l.unitPrice, currency)} (${vatLabel(l)})`,
  }));
  const net = list.reduce((t, l) => t + Number(l.quantity ?? 1) * Number(l.unitPrice ?? 0), 0);
  return [...fields, { label: "Before VAT", value: money(Math.round(net * 100) / 100, currency) }];
}

/** What the person sees on the card: plain labels for exactly what will be created. */
export async function describeProposal(
  companyId: string,
  t: AssistantDraftTool,
  input: Record<string, unknown>,
): Promise<Proposal> {
  const base = { tool: t.name, input };
  switch (t.name) {
    case "create_draft_invoice":
    case "create_draft_quote": {
      const isQuote = t.name === "create_draft_quote";
      return {
        ...base,
        title: isQuote ? "Draft quote" : "Draft invoice",
        fields: [
          { label: "For", value: String(input.client ?? "") },
          { label: "Dated", value: day(input.issueDate, "Today") },
          isQuote
            ? { label: "Valid until", value: day(input.validUntil, "No end date") }
            : { label: "Due", value: day(input.dueDate, "On your usual payment terms") },
          ...lineFields(input.lines, input.currency),
          ...(input.notes ? [{ label: "Notes", value: String(input.notes) }] : []),
        ],
      };
    }
    case "create_draft_expense":
    case "create_draft_reimbursement":
      return {
        ...base,
        title: t.name === "create_draft_reimbursement" ? "Claim back money you spent" : "Expense for review",
        fields: [
          { label: "What", value: String(input.description ?? "") },
          { label: "Amount", value: money(input.amount) },
          { label: "Spent on", value: day(input.spentOn, "Today") },
          ...(input.category ? [{ label: "Category", value: String(input.category) }] : []),
          ...(t.name === "create_draft_reimbursement"
            ? [{ label: "Paid by", value: "You, with your own money" }]
            : []),
        ],
      };
    case "create_client":
      return {
        ...base,
        title: "New client",
        fields: [
          { label: "Name", value: String(input.name ?? "") },
          ...(input.companyName ? [{ label: "Business", value: String(input.companyName) }] : []),
          ...(input.email ? [{ label: "Email", value: String(input.email) }] : []),
          ...(input.address ? [{ label: "Address", value: String(input.address) }] : []),
          ...(input.currency ? [{ label: "Bills in", value: String(input.currency) }] : []),
        ],
      };
    case "categorise_bank_payments": {
      const choices = Array.isArray(input.payments)
        ? (input.payments as Array<{ id?: unknown; category?: unknown }>)
        : [];
      const ids = choices.map((c) => String(c.id ?? ""));
      const rows = ids.length
        ? await getDb()
            .select({
              id: bankTransactions.id,
              counterparty: bankTransactions.counterparty,
              bookedAt: bankTransactions.bookedAt,
              amountPence: bankTransactions.amountPence,
            })
            .from(bankTransactions)
            .where(
              and(
                inArray(bankTransactions.id, ids),
                rowOfCompany(bankTransactions.bankAccountId, bankAccounts, companyId),
              ),
            )
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      return {
        ...base,
        title: "Bank payment categories",
        fields: choices.map((c) => {
          const row = byId.get(String(c.id ?? ""));
          return {
            label: row
              ? `${row.counterparty ?? "Payment"}, ${formatIsoDateUk(row.bookedAt)}, ${formatGBP(Math.abs(row.amountPence))}`
              : "A payment Alfa couldn't find",
            value: String(c.category ?? ""),
          };
        }),
      };
    }
    default:
      return {
        ...base,
        title: t.name.replace(/_/g, " "),
        fields: Object.entries(input).map(([label, value]) => ({ label, value: JSON.stringify(value) })),
      };
  }
}
