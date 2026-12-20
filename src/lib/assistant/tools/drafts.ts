import "server-only";
import { TAX_CODES, defaultLineTax } from "@/lib/tax-codes";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq, ilike, or } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, companies, invoices, quotes } from "@/db/schema";
import { formatBankCategory } from "@/lib/bank/categories";
import { fuzzySimilarity } from "@/lib/bank/fuzzy";
import { PROPOSAL_LIMIT, applyBankCategories } from "@/lib/bookkeeper/propose";
import { parseClientInput } from "@/lib/clients/schema";
import { formatIsoDateUk, todayIsoDate } from "@/lib/dates";
import { EXPENSE_CATEGORIES } from "@/lib/expenses/categories";
import { createExpenseRecord } from "@/lib/expenses/create";
import { parseExpenseInput } from "@/lib/expenses/schema";
import { createDraftInvoiceRecord } from "@/lib/invoices/create";
import { parseInvoiceInput } from "@/lib/invoices/schema";
import { createDraftQuoteRecord } from "@/lib/quotes/create";
import { parseQuoteInput } from "@/lib/quotes/schema";
import { formatQuoteReference } from "@/lib/quotes/status";
import { defaultDueDate } from "@/lib/invoices/status";
import { DOCUMENT_CURRENCIES, describeDocumentRate, isDocumentCurrency, STERLING } from "@/lib/currency";
import { formatDocumentAmount, formatGBP } from "@/lib/money";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import type { ActionResult } from "@/actions/result";
import {
  defineDraftTool,
  isoDate,
  type AssistantDraftTool,
  type DraftResult,
  type DraftToolContext,
} from "./define";

function failed(result: Extract<ActionResult, { ok: false }>): DraftResult {
  const details = Object.values(result.fieldErrors ?? {});
  return { ok: false, error: details.length > 0 ? details.join(". ") : result.error };
}

/** One of the company's clients by name: an exact match, or the only partial one. */
async function findClient(
  companyId: string,
  name: string,
): Promise<
  | { ok: true; id: string; name: string; defaultCurrency: string | null }
  | { ok: false; error: string }
> {
  const wanted = name.trim();
  const escaped = wanted.replace(/[\\%_]/g, (c) => `\\${c}`);
  // list_clients shows the business name where there is one, so match either.
  const rows = await getDb()
    .select({
      id: clients.id,
      contact: clients.name,
      business: clients.companyName,
      defaultCurrency: clients.defaultCurrency,
    })
    .from(clients)
    .where(
      and(
        eq(clients.companyId, companyId),
        or(ilike(clients.name, `%${escaped}%`), ilike(clients.companyName, `%${escaped}%`)),
      ),
    )
    .limit(10);
  const same = (v: string | null) => (v ?? "").trim().toLowerCase() === wanted.toLowerCase();
  const exact = rows.filter((r) => same(r.contact) || same(r.business));
  const matches = (exact.length > 0 ? exact : rows).map((r) => ({
    id: r.id,
    name: r.business || r.contact,
    defaultCurrency: r.defaultCurrency,
  }));
  if (matches.length === 1) return { ok: true, ...matches[0]! };
  if (matches.length === 0) {
    return {
      ok: false,
      error: `No client called "${wanted}". Check list_clients, or create the client first.`,
    };
  }
  return {
    ok: false,
    error: `More than one client matches "${wanted}": ${matches.map((m) => m.name).join(", ")}. Say which one.`,
  };
}

/**
 * An amount in pounds, refused unless it's whole pence, so what's created is
 * exactly what the person confirmed rather than a rounded float.
 */
function pounds(max: number) {
  return z
    .number()
    .min(0)
    .max(max)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use pounds and pence: at most 2 decimal places");
}

const invoiceLine = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().positive().max(1_000_000).default(1),
  unitPrice: pounds(10_000_000).describe(
    "Price per unit in the document's currency (pounds unless a currency is given), before VAT",
  ),
  taxCode: z
    .enum(TAX_CODES)
    .optional()
    .describe(
      "VAT tax code for this line, e.g. standard (20%), reduced (5%), zero_rated, exempt or outside_scope. Leave out to use vatRate or the company's usual code",
    ),
  vatRate: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe("VAT % for this line (0, 5 or 20) when no taxCode is given; leave both out to use the company's usual code"),
});

type LineInput = z.infer<typeof invoiceLine>;

const documentCurrency = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isDocumentCurrency, `Use one of ${DOCUMENT_CURRENCIES.join(", ")}`)
  .optional()
  .describe(
    "ISO currency code the client is billed in, e.g. USD or EUR. Leave out to use the client's usual currency, or GBP",
  );

/** The currency asked for, else the client's usual one, else sterling. */
function currencyFor(asked: string | undefined, client: { defaultCurrency: string | null }) {
  return asked ?? (isDocumentCurrency(client.defaultCurrency) ? client.defaultCurrency! : STERLING);
}

/** The currency and totals columns invoices and quotes share. */
function totalsColumns(t: typeof invoices | typeof quotes) {
  return {
    currency: t.currency,
    fxRate: t.fxRate,
    fxRateDate: t.fxRateDate,
    fxRateSource: t.fxRateSource,
    netMinor: t.netMinor,
    vatMinor: t.vatMinor,
    grossMinor: t.grossMinor,
    netPence: t.netPence,
    vatPence: t.vatPence,
    grossPence: t.grossPence,
  };
}

type TotalsRow = {
  currency: string;
  fxRate: number;
  fxRateDate: string | null;
  fxRateSource: string | null;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  netPence: number;
  vatPence: number;
  grossPence: number;
};

/** Totals as the person sees them: in the document's currency, with pounds for a foreign one. */
function draftTotals(doc: TotalsRow) {
  return {
    currency: doc.currency,
    net: formatDocumentAmount(doc.netMinor, doc.netPence, doc.currency),
    vat: formatDocumentAmount(doc.vatMinor, doc.vatPence, doc.currency),
    total: formatDocumentAmount(doc.grossMinor, doc.grossPence, doc.currency),
    ...(doc.currency !== STERLING
      ? {
          exchangeRate: describeDocumentRate({
            ...doc,
            fxRateSource: doc.fxRateSource as "boe" | "manual" | null,
          }),
        }
      : {}),
  };
}

/**
 * Lines as the shared invoice and quote schemas expect them. A line with
 * neither a code nor a rate takes the company's default code.
 */
function documentLines(lines: LineInput[], company: Parameters<typeof defaultLineTax>[0]) {
  const fallback = defaultLineTax(company);
  return lines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unitPricePounds: l.unitPrice.toFixed(2),
    ...(l.taxCode || l.vatRate !== undefined
      ? { taxCode: l.taxCode, vatRate: l.vatRate }
      : { taxCode: fallback.taxCode, vatRate: fallback.vatRate }),
  }));
}

const expenseInput = z.object({
  description: z.string().trim().min(1).max(500).describe("What it was for, and who from"),
  amount: pounds(10_000_000)
    .refine((v) => v > 0, "Enter an amount above zero")
    .describe("Total paid in pounds, including any VAT"),
  spentOn: isoDate.optional().describe("Defaults to today"),
  category: z
    .enum(EXPENSE_CATEGORIES)
    .optional()
    .describe("Meals with clients go in Client entertainment; other food and drink in Subsistence. Fuel and car costs in Vehicle and fuel"),
  taxCode: z
    .enum(TAX_CODES)
    .optional()
    .describe("VAT tax code on the receipt, if known, e.g. standard, reduced, zero_rated, exempt or reverse_charge"),
  vatRate: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe("VAT % on the receipt (0, 5 or 20), if known and no taxCode is given"),
});

/**
 * File an expense for review, as an emailed receipt is. With `paidPersonally`
 * it records that the person said they paid, so approving it defaults to
 * paying them back; the reviewer still confirms.
 */
async function queueExpense(
  { companyId, localUserId }: DraftToolContext,
  input: z.infer<typeof expenseInput>,
  { paidPersonally }: { paidPersonally: boolean },
): Promise<DraftResult> {
  const parsed = parseExpenseInput({
    description: input.description,
    category: input.category ?? "",
    spentAt: input.spentOn ?? todayIsoDate(),
    amountPounds: input.amount.toFixed(2),
    currency: "GBP",
    // Placeholder: a pending expense's status is chosen when it's approved.
    status: "recorded",
    taxCode: input.taxCode,
    vatRate: input.vatRate ?? 0,
  });
  if (!parsed.ok) return failed(parsed);

  const created = await createExpenseRecord({ companyId, localUserId }, parsed.data, {
    pending: true,
    ...(paidPersonally ? { statedPaymentSource: { source: "personal", via: "assistant" } } : {}),
  });
  if (!created.ok) return failed(created);
  revalidatePath("/expenses");

  return {
    ok: true,
    id: created.id!,
    draft: {
      status: paidPersonally
        ? "Waiting for review in Alfa, marked as paid with your own money. Once it's approved, the company owes it to you. Add the receipt when you approve it."
        : "Waiting for review in Alfa. Add the receipt and say who paid when you approve it.",
      description: parsed.data.description,
      amount: formatGBP(parsed.data.amountPence),
      spentOn: formatIsoDateUk(parsed.data.spentAt),
      category: parsed.data.category || null,
    },
  };
}

/** How alike two names must be (0 to 100) before Alfa asks if they're the same client. */
const SIMILAR_NAME = 90;

/** Existing clients a new one might duplicate: the same email, or a very similar name. */
async function similarClients(
  db: Pick<ReturnType<typeof getDb>, "select">,
  companyId: string,
  wanted: { name: string; companyName: string | null; email: string | null },
): Promise<string[]> {
  const rows = await db
    .select({ name: clients.name, companyName: clients.companyName, email: clients.email })
    .from(clients)
    .where(eq(clients.companyId, companyId));
  const names = [wanted.name, wanted.companyName].filter((n): n is string => !!n && n.trim().length >= 3);
  return rows
    .filter((r) => {
      if (wanted.email && r.email && r.email.toLowerCase() === wanted.email.toLowerCase()) return true;
      const theirs = [r.name, r.companyName].filter((n): n is string => !!n && n.trim().length >= 3);
      return names.some((n) => theirs.some((t) => fuzzySimilarity(n, t) >= SIMILAR_NAME));
    })
    .slice(0, 5)
    .map((r) => [r.companyName || r.name, r.companyName ? r.name : null, r.email].filter(Boolean).join(", "));
}

/**
 * Tools that create something for the person to check in Alfa. Founders only
 * (accounts:write); nothing is sent, paid, approved or deleted.
 */
export const DRAFT_TOOLS: readonly AssistantDraftTool[] = [
  defineDraftTool({
    name: "create_draft_invoice",
    audit: { action: "invoice.create", entityType: "invoice" },
    href: (id) => `/invoices/${id}`,
    description:
      "Create a DRAFT invoice for an existing client. It is not sent: the person reviews and sends it in Alfa. Confirm the client, lines and prices with the person before calling, and call once per invoice.",
    permission: "accounts:write",
    inputSchema: z.object({
      client: z.string().trim().min(1).max(200).describe("The client's name, as in list_clients"),
      lines: z.array(invoiceLine).min(1).max(50),
      issueDate: isoDate.optional().describe("Defaults to today"),
      dueDate: isoDate.optional().describe("Defaults to the company's payment terms"),
      currency: documentCurrency,
      notes: z.string().trim().max(2000).optional(),
    }),
    execute: async ({ companyId, localUserId }, input) => {
      const client = await findClient(companyId, input.client);
      if (!client.ok) return client;
      const company = await getOrCreateCompanySettings(companyId);
      const issueDate = input.issueDate ?? todayIsoDate();
      const parsed = parseInvoiceInput({
        clientId: client.id,
        issueDate,
        dueDate: input.dueDate ?? defaultDueDate(issueDate, company.invoicePaymentTermsDays),
        currency: currencyFor(input.currency, client),
        fxRate: "",
        notes: input.notes ?? "",
        lines: documentLines(input.lines, company),
      });
      if (!parsed.ok) return failed(parsed);

      const created = await createDraftInvoiceRecord({ companyId, localUserId }, parsed.data);
      if (!created.ok) return failed(created);
      revalidatePath("/invoices");
      revalidatePath("/dashboard");

      const [invoice] = await getDb()
        .select({
          number: invoices.number,
          issueDate: invoices.issueDate,
          dueDate: invoices.dueDate,
          ...totalsColumns(invoices),
        })
        .from(invoices)
        .where(and(eq(invoices.id, created.id!), eq(invoices.companyId, companyId)))
        .limit(1);
      return {
        ok: true,
        id: created.id!,
        draft: {
          status: "Draft invoice. Not sent: review and send it in Alfa.",
          number: invoice!.number,
          client: client.name,
          issueDate: formatIsoDateUk(invoice!.issueDate),
          dueDate: formatIsoDateUk(invoice!.dueDate),
          ...draftTotals(invoice!),
        },
      };
    },
  }),
  defineDraftTool({
    name: "create_draft_quote",
    audit: { action: "quote.create", entityType: "quote" },
    href: (id) => `/quotes/${id}`,
    description:
      "Create a DRAFT quote for an existing client. It is not sent: the person reviews and sends it in Alfa. Confirm the client, lines and prices with the person before calling, and call once per quote.",
    permission: "accounts:write",
    inputSchema: z.object({
      client: z.string().trim().min(1).max(200).describe("The client's name, as in list_clients"),
      lines: z.array(invoiceLine).min(1).max(50),
      issueDate: isoDate.optional().describe("Defaults to today"),
      validUntil: isoDate.optional().describe("Last day the client can accept it, if the person gives one"),
      currency: documentCurrency,
      notes: z.string().trim().max(2000).optional(),
    }),
    execute: async ({ companyId, localUserId }, input) => {
      const client = await findClient(companyId, input.client);
      if (!client.ok) return client;
      const company = await getOrCreateCompanySettings(companyId);
      const issueDate = input.issueDate ?? todayIsoDate();
      if (input.validUntil && input.validUntil < issueDate) {
        return { ok: false, error: "The valid-until date is before the quote's date." };
      }
      const parsed = parseQuoteInput({
        clientId: client.id,
        issueDate,
        validUntil: input.validUntil ?? "",
        currency: currencyFor(input.currency, client),
        fxRate: "",
        notes: input.notes ?? "",
        lines: documentLines(input.lines, company),
      });
      if (!parsed.ok) return failed(parsed);

      const created = await createDraftQuoteRecord({ companyId, localUserId }, parsed.data);
      if (!created.ok) return failed(created);
      revalidatePath("/quotes");

      const [quote] = await getDb()
        .select({
          number: quotes.number,
          version: quotes.version,
          issueDate: quotes.issueDate,
          validUntil: quotes.validUntil,
          ...totalsColumns(quotes),
        })
        .from(quotes)
        .where(and(eq(quotes.id, created.id!), eq(quotes.companyId, companyId)))
        .limit(1);
      return {
        ok: true,
        id: created.id!,
        draft: {
          status: "Draft quote. Not sent: review and send it in Alfa.",
          reference: formatQuoteReference(quote!.number, quote!.version),
          client: client.name,
          issueDate: formatIsoDateUk(quote!.issueDate),
          validUntil: formatIsoDateUk(quote!.validUntil),
          ...draftTotals(quote!),
        },
      };
    },
  }),
  defineDraftTool({
    name: "create_draft_expense",
    audit: { action: "expense.create", entityType: "expense" },
    href: (id) => `/expenses/${id}`,
    description:
      "Add an expense to Alfa's review queue, like an emailed receipt. It isn't recorded until someone approves it in Alfa, where they add the receipt and say who paid. If the person paid with their own money and wants it back, use create_draft_reimbursement instead. Confirm the details with the person before calling, and call once per expense.",
    permission: "accounts:write",
    inputSchema: expenseInput,
    execute: (ctx, input) => queueExpense(ctx, input, { paidPersonally: false }),
  }),
  defineDraftTool({
    name: "create_draft_reimbursement",
    audit: { action: "expense.create", entityType: "expense" },
    href: (id) => `/expenses/${id}`,
    description:
      "For something the person paid for with their own money, such as \"I paid for the hotel myself\": adds it to Alfa's review queue marked as paid personally, so when it's approved the company owes them it back. Only for the person you're talking to. Nothing is paid. Confirm the details with the person before calling, and call once per expense.",
    permission: "accounts:write",
    inputSchema: expenseInput,
    execute: (ctx, input) => queueExpense(ctx, input, { paidPersonally: true }),
  }),
  defineDraftTool({
    name: "categorise_bank_payments",
    audit: { action: "ai.accept_categories", entityType: "bank_transaction" },
    href: () => "/transactions",
    description:
      "Set categories on uncategorised bank payments, as the person accepted or changed them from suggest_bank_categories. Use the ids it gave and one of its categories. Payments already categorised or in a locked period are left alone. Show the person the list and wait for their yes before calling.",
    permission: "accounts:write",
    inputSchema: z.object({
      payments: z
        .array(
          z.object({
            id: z.string().uuid().describe("The payment's id from suggest_bank_categories"),
            category: z.string().trim().min(1).max(120).describe("A category value or label from suggest_bank_categories"),
          }),
        )
        .min(1)
        .max(PROPOSAL_LIMIT),
    }),
    execute: async ({ companyId }, input) => {
      const outcome = await applyBankCategories(companyId, input.payments);
      if (outcome.changed.length === 0) {
        return {
          ok: false,
          error: `None of the payments could be changed. ${outcome.skipped.map((s) => s.why).join(" ")}`.trim(),
        };
      }
      revalidatePath("/transactions");
      revalidatePath("/spending");
      revalidatePath("/bookkeeper");
      return {
        ok: true,
        draft: {
          status: `Categorised ${outcome.changed.length} payment${outcome.changed.length === 1 ? "" : "s"}. You can change any of them on Transactions.`,
          changed: outcome.changed.map((c) => ({ id: c.id, category: formatBankCategory(c.category) })),
          ...(outcome.skipped.length > 0 ? { notChanged: outcome.skipped } : {}),
        },
        auditMeta: { count: outcome.changed.length, ids: outcome.changed.map((c) => c.id) },
      };
    },
  }),
  defineDraftTool({
    name: "create_client",
    audit: { action: "client.create", entityType: "client" },
    href: (id) => (id ? `/clients/${id}` : "/clients"),
    description:
      "Add a client, so invoices and quotes can be made for them. If Alfa already has a client with a similar name or the same email, nothing is created and the matches are returned: ask the person, and only call again with notADuplicate true if they say it's someone different. Confirm the details with the person before calling.",
    permission: "accounts:write",
    inputSchema: z.object({
      name: z.string().trim().min(1).max(200).describe("The contact person's name, or the business name if there's no contact"),
      companyName: z.string().trim().max(200).optional().describe("The client's business name, if different from the contact"),
      email: z.string().trim().email().max(320).optional(),
      address: z.string().trim().max(1000).optional().describe("Postal address, one line per line"),
      currency: documentCurrency,
      notADuplicate: z
        .boolean()
        .optional()
        .describe("Only true once the person has said a similar existing client is someone else"),
    }),
    execute: async ({ companyId }, input) => {
      const parsed = parseClientInput({
        name: input.name,
        companyName: input.companyName ?? "",
        email: input.email ?? "",
        addressLines: input.address ?? "",
        notes: "",
        defaultCurrency: input.currency ?? "",
      });
      if (!parsed.ok) return failed(parsed);

      // Check and add under a lock on the company, so two calls at once
      // can't both find no match and add the same client twice.
      const added = await getDb().transaction(async (tx) => {
        await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
        if (!input.notADuplicate) {
          const similar = await similarClients(tx, companyId, parsed.data);
          if (similar.length > 0) return { kind: "similar" as const, similar };
        }
        const [row] = await tx
          .insert(clients)
          .values({ companyId, ...parsed.data })
          .returning({ id: clients.id });
        return { kind: "added" as const, id: row!.id };
      });
      if (added.kind === "similar") {
        return {
          ok: false,
          error: `Alfa already has a client like this: ${added.similar.join("; ")}. Ask the person whether it's the same client. Only if it isn't, call again with notADuplicate true.`,
        };
      }
      const row = { id: added.id };
      revalidatePath("/clients");
      revalidatePath("/dashboard");
      return {
        ok: true,
        id: row.id,
        draft: {
          status: "Client added. You can change their details in Alfa.",
          name: parsed.data.companyName || parsed.data.name,
          contact: parsed.data.companyName ? parsed.data.name : null,
          email: parsed.data.email,
          currency: parsed.data.defaultCurrency ?? STERLING,
        },
      };
    },
  }),
];
