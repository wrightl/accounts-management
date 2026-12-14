"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { DRAFT_TOOLS } from "@/lib/assistant/tools/drafts";
import { runDraftOnce } from "@/lib/assistant/run-draft";
import { writeAudit } from "@/lib/audit";
import { requireActionPermission } from "@/lib/auth";
import { mutate, mutateWide } from "@/lib/mutate";
import { firstWinDestination, isFirstWinPath } from "@/lib/first-win/paths";
import { recordBankFirstWin } from "@/lib/first-win/queries";
import { expireGettingStarted } from "@/lib/getting-started/queries";
import { poundsInputToPence } from "@/lib/income-tax/mtd";
import { parseWithFieldErrors } from "@/lib/validation/field-errors";
import { inviteUser } from "@/actions/users";
import type { ActionResult } from "@/actions/result";

const PATHS = ["/dashboard", "/welcome"];

function tool(name: string) {
  return DRAFT_TOOLS.find((t) => t.name === name)!;
}

const firstInvoiceSchema = z.object({
  clientName: z.string().trim().min(1, "Enter who the invoice is for").max(200, "Keep the name to 200 characters"),
  clientEmail: z
    .union([z.literal(""), z.string().trim().email("Enter a valid email address")])
    .transform((v) => v || undefined),
  description: z.string().trim().min(1, "Say what the invoice is for").max(500, "Keep this to 500 characters"),
  // Strictly pounds and pence ("1,200" or "1200.50"), as whole pence.
  amount: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const pence = poundsInputToPence(v);
      if (pence === null || pence <= 0 || pence > 1_000_000_000) {
        ctx.addIssue({ code: "custom", message: "Enter an amount in pounds, like 1,200" });
        return z.NEVER;
      }
      return pence;
    }),
});

export type FirstInvoiceResult = ActionResult & { href?: string };

/**
 * "Get paid": add the client and a draft invoice from one short form. The
 * invoice is only a draft, so it opens for the person to check and send.
 */
export async function createFirstInvoice(formData: FormData): Promise<FirstInvoiceResult> {
  const parsed = parseWithFieldErrors(firstInvoiceSchema, {
    clientName: formData.get("clientName") ?? "",
    clientEmail: formData.get("clientEmail") ?? "",
    description: formData.get("description") ?? "",
    amount: formData.get("amount") ?? "",
  });
  if (!parsed.ok) return parsed;
  const data = parsed.data;

  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }): Promise<FirstInvoiceResult> => {
      const owner = { companyId, localUserId, via: "first_win" as const };
      // A client with the same name already there is used as it is.
      const client = await runDraftOnce({
        ...owner,
        tool: tool("create_client"),
        input: { name: data.clientName, ...(data.clientEmail ? { email: data.clientEmail } : {}) },
      });
      const invoice = await runDraftOnce({
        ...owner,
        tool: tool("create_draft_invoice"),
        input: { client: data.clientName, lines: [{ description: data.description, quantity: 1, unitPrice: data.amount / 100 }] },
      });
      if (invoice.kind === "error") {
        const why = client.kind === "error" ? client.message : invoice.message;
        return { ok: false, error: why };
      }
      const invoiceId = invoice.kind === "created" ? invoice.result.id! : invoice.entityId;
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "onboarding.first_win",
        entityType: "invoice",
        entityId: invoiceId,
        meta: { path: "get_paid" },
      });
      expireGettingStarted(companyId);
      return { ok: true, id: invoiceId, href: `/invoices/${invoiceId}` };
    },
    { paths: [...PATHS, "/invoices", "/clients"] },
  );
}

/**
 * The last step of a bank path: records the first win, then opens the page
 * with the result (Safe to pay, the Income Tax estimate or the bookkeeper).
 */
export async function finishFirstWin(path: string): Promise<ActionResult & { href?: string }> {
  if (!isFirstWinPath(path) || path === "get_paid") return { ok: false, error: "Unknown step." };
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId, entityType }) => {
      // Finishing again, from a second tab or by going back, still opens the result.
      if ((await recordBankFirstWin({ companyId, localUserId, path })) === "no_payments") {
        return { ok: false as const, error: "Bring in your bank first: connect it or upload a statement." };
      }
      expireGettingStarted(companyId);
      return { ok: true as const, id: companyId, href: firstWinDestination(path, entityType) };
    },
    { paths: PATHS },
  );
}

/** Skip stops offering the first step, and goes back to the rest of Getting started. */
export async function skipFirstWin(): Promise<void> {
  await mutate(
    "accounts:write",
    async ({ companyId }) => {
      expireGettingStarted(companyId);
      return { ok: true, id: companyId };
    },
    { audit: { action: "onboarding.first_win_skipped", entityType: "company" }, paths: PATHS },
  );
  // Getting started sends on to the dashboard when nothing else is left there.
  redirect("/welcome");
}

/** Invite the person's accountant with the accountant role, as Users does. */
export async function inviteAccountant(formData: FormData): Promise<ActionResult> {
  // inviteUser checks again; this keeps the check visible where the action is.
  const authz = await requireActionPermission("users:manage");
  if (!authz.ok) return authz;
  const form = new FormData();
  form.set("email", String(formData.get("email") ?? ""));
  form.set("role", "accountant");
  return inviteUser(form);
}
