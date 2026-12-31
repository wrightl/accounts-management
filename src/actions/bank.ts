"use server";

import { and, eq, isNull, notInArray, or } from "drizzle-orm";
import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { recordScopeFor, forAccountant } from "@/lib/accountant/record-scope";
import { isUuid, parseLabelIds } from "@/lib/labels/params";
import { MAX_BULK_ROWS } from "@/lib/labels/queries";
import { recordQueriesFor } from "@/lib/queries/queries";
import { mutate, mutateWide } from "@/lib/mutate";
import { getDb } from "@/db";
import { bankAccounts, companies, users } from "@/db/schema";
import { parseIsoDate } from "@/lib/dates";
import { poundsToPence } from "@/lib/money";
import { getBankFeedAdapter } from "@/lib/bank/adapters";
import { ingestBankRows } from "@/lib/bank/ingest";
import { setBankAccountCards } from "@/lib/bank/company-cards";
import { parseCsvTable } from "@/lib/bank/csv";
import { parseGenericCsvMapping, isGenericCsvMapping } from "@/lib/bank/generic-csv";
import {
  detectBankProvider,
  getMatchedColumnLabels,
  matchesPresetFingerprint,
} from "@/lib/bank/presets";
import {
  getImportHelp,
  getPresetExpectedColumns,
} from "@/lib/bank/import-help";
import {
  BANK_PROVIDERS,
  bankLabel,
  isBankProviderId,
  isPresetBankProviderId,
  parseProviderFromLegacyName,
  type BankProviderId,
  type PresetBankProviderId,
} from "@/lib/bank/providers";
import {
  BANK_PAGE_SIZE,
  parseBankPageSize,
  type BankListParams,
} from "@/lib/bank/list-params";
import { sortRefunds } from "@/lib/bank/refunds-to-sort";
import {
  clearBankCreditExplanation,
  confirmMatch,
  confirmMatchesBatch,
  dismissMatch,
  dismissMatchesBatch,
  explainBankCredit,
  explainBankCredits,
  explainOwnerTransactions,
  isOwnerExplainType,
  findBankTransactionsForInvoice,
  listLinkableReceiptsForInvoice,
  findReimbursementBankMatches,
  getOrCreateBankAccount,
  listBankTransactions,
  ReconciliationError,
  saveBankAccountCsvMapping,
  suggestMatches,
  updateTransactionCategory,
  type BankTransactionListResult,
  type InvoiceBankMatch,
  type ReimbursementBankMatch,
  type SuggestedMatch,
} from "@/lib/bank/queries";
import {
  ExpenseLinkError,
  linkExpenseToBankTx,
  listBankDebitCandidatesForExpense,
  listExpenseCandidatesForBankTx,
  unlinkExpenseMatch,
  type BankDebitLinkCandidate,
  type ExpenseLinkCandidate,
} from "@/lib/bank/expense-link";
import {
  isCreditExplainType,
  type CreditExplainType,
} from "@/lib/bank/credit-explain";
import {
  createIncomeCategory,
  deleteUnusedIncomeCategory,
} from "@/lib/bank/income-category-catalog";
import {
  createBankSpendingCategory,
  deleteUnusedBankSpendingCategory,
  renameBankSpendingCategory,
} from "@/lib/bank/spending-categories";
import { resolveBankFieldsFromForm } from "@/lib/bank/resolve-bank-fields";
import type { ActionResult } from "@/actions/result";

async function resolveCompanyBankProvider(
  companyId: string,
): Promise<
  | { ok: true; provider: BankProviderId; bankName: string | null }
  | { ok: false; error: string; needsBank?: true }
> {
  const db = getDb();
  const [company] = await db
    .select({
      bankProvider: companies.bankProvider,
      bankName: companies.bankName,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!company) {
    return { ok: false, error: "Company not found" };
  }

  let provider: BankProviderId | null = null;
  if (company.bankProvider && isBankProviderId(company.bankProvider)) {
    provider = company.bankProvider;
  } else if (company.bankName) {
    provider = parseProviderFromLegacyName(company.bankName);
  }

  if (!provider) {
    return {
      ok: false,
      error: "Choose your bank in Settings before importing a CSV.",
      needsBank: true,
    };
  }

  return { ok: true, provider, bankName: company.bankName };
}

export async function loadBankTransactionsPage(input: {
  q?: string;
  type?: BankListParams["type"];
  category?: string;
  reconciliation?: BankListParams["reconciliation"];
  labels?: string[];
  from?: string;
  to?: string;
  page: number;
  pageSize?: number;
}): Promise<
  | { ok: true; result: BankTransactionListResult }
  | { ok: false; error: string }
> {
  const authz = await requireActionPermission("records:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }
  const companyId = authz.user.companyId;

  const page = Math.max(1, Math.trunc(input.page));
  const pageSize = input.pageSize ?? BANK_PAGE_SIZE;

  const scope = recordScopeFor(authz.user.role);
  const result = await listBankTransactions(companyId, {
    scope,
    q: input.q,
    type: input.type,
    category: input.category,
    reconciliation: input.reconciliation,
    labels: parseLabelIds(input.labels),
    from: input.from,
    to: input.to,
    page,
    pageSize: parseBankPageSize(String(pageSize)),
  });

  const queries = await recordQueriesFor(
    authz.user.role,
    companyId,
    "bank_transaction",
    result.rows.map((r) => r.id),
  );
  const rows = scope === "pack"
    ? result.rows.map(forAccountant)
    : result.rows;
  return {
    ok: true,
    result: { ...result, rows: rows.map((r) => ({ ...r, queries: queries.get(r.id) })) },
  };
}

/**
 * True for a company row with no bank to import as: the same rule as
 * `resolveCompanyBankProvider`, which falls back to the old free-text
 * bank name when there's no recognised provider.
 */
function noBankChosen() {
  return and(
    or(isNull(companies.bankProvider), notInArray(companies.bankProvider, BANK_PROVIDERS.map((p) => p.id))),
    or(isNull(companies.bankName), eq(companies.bankName, "")),
  );
}

/**
 * Choose the bank from the import dialog, so a new business can upload its
 * first statement without going through Settings. Only fills the bank in while
 * none is chosen (checked in the same statement as the write): changing an
 * existing one stays in Settings, behind settings:manage.
 */
export async function chooseImportBank(formData: FormData): Promise<ActionResult> {
  const bank = resolveBankFieldsFromForm({
    bankProvider: formData.get("bankProvider"),
    bankName: formData.get("bankName"),
    required: true,
  });
  if (!bank.ok) {
    const field = bank.error.toLowerCase().includes("bank name") ? "bankName" : "bankProvider";
    return { ok: false, error: bank.error, fieldErrors: { [field]: bank.error } };
  }

  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }): Promise<ActionResult> => {
      // A bank chosen meanwhile (another tab, Settings) is kept; the dialog
      // reloads and imports as that one.
      const chosen = await getDb()
        .update(companies)
        .set({
          bankProvider: bank.value.bankProvider,
          bankName: bank.value.bankName,
          updatedAt: new Date(),
        })
        .where(and(eq(companies.id, companyId), noBankChosen()))
        .returning({ id: companies.id });
      // Audited only when this call chose the bank, not when one was kept.
      if (chosen.length > 0) {
        await writeAudit({
          companyId,
          actorUserId: localUserId,
          action: "settings.bank_chosen",
          entityType: "company_settings",
          entityId: companyId,
          meta: { bankProvider: bank.value.bankProvider },
        });
      }
      return { ok: true, id: companyId };
    },
    { paths: ["/transactions", "/settings/business", "/welcome"] },
  );
}

export async function getBankImportContext(): Promise<
  | {
      ok: true;
      provider: BankProviderId;
      bankLabel: string;
      savedMapping: import("@/lib/bank/types").GenericCsvMapping | null;
      importHelp: string | null;
      expectedColumns: string[];
    }
  | { ok: false; error: string; needsBank?: true }
> {
  return mutateWide("accounts:write", async ({ companyId }) => {
    const resolved = await resolveCompanyBankProvider(companyId);
    if (!resolved.ok) return resolved;

    const account = await getOrCreateBankAccount(
      companyId,
      resolved.provider,
      resolved.bankName,
    );
    const mapping = account.csvMapping ?? null;

    if (isPresetBankProviderId(resolved.provider)) {
      return {
        ok: true,
        provider: resolved.provider,
        bankLabel: bankLabel(resolved.provider),
        savedMapping: mapping,
        importHelp: getImportHelp(resolved.provider),
        expectedColumns: getPresetExpectedColumns(resolved.provider),
      };
    }

    return {
      ok: true,
      provider: resolved.provider,
      bankLabel: resolved.bankName?.trim() || "Other bank",
      savedMapping: mapping,
      importHelp: null,
      expectedColumns: [],
    };
  });
}

export async function importBankCsv(formData: FormData): Promise<
  ActionResult & {
    inserted?: number;
    skipped?: number;
    skippedNonGbp?: number;
    suggestions?: SuggestedMatch[];
    /** Client should open the generic column mapper for this file. */
    needsMapping?: boolean;
    detectedProvider?: PresetBankProviderId | null;
    matchedColumns?: { role: string; header: string }[];
    usedProvider?: BankProviderId;
  }
> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const resolved = await resolveCompanyBankProvider(companyId);
      if (!resolved.ok) return resolved;

      const file = formData.get("csv");
      if (!(file instanceof File) || file.size === 0) {
        return { ok: false, error: "Choose a CSV statement file" };
      }

      const text = await file.text();
      const { headers, rawHeaders } = parseCsvTable(text);
      const forceMapper = formData.get("forceMapper") === "1";
      const mappingFromForm = parseGenericCsvMapping(formData.get("csvMapping"));

      let importProvider: BankProviderId = resolved.provider;
      const mapping = mappingFromForm;
      let detected: PresetBankProviderId | null = null;

      if (forceMapper || resolved.provider === "other") {
        importProvider = "other";
        if (!mapping) {
          return {
            ok: false,
            error: "Map the CSV columns for your bank before importing.",
            needsMapping: true,
            detectedProvider: detectBankProvider(headers),
          };
        }
      } else if (isPresetBankProviderId(resolved.provider)) {
        if (matchesPresetFingerprint(resolved.provider, headers)) {
          importProvider = resolved.provider;
        } else {
          detected = detectBankProvider(headers);
          if (detected && detected !== resolved.provider) {
            // Unique other preset — import with that adapter for this file only.
            importProvider = detected;
          } else if (mapping) {
            importProvider = "other";
          } else {
            return {
              ok: false,
              error:
                "This file does not match your bank in Settings. Map the columns below, or change the bank in Settings.",
              needsMapping: true,
              detectedProvider: detected,
            };
          }
        }
      }

      let rows;
      try {
        rows = getBankFeedAdapter(
          importProvider,
          importProvider === "other" ? mapping : null,
        ).parse(text);
      } catch (e) {
        // Fingerprint rejection → guided mapper instead of hard error.
        if (importProvider !== "other" && !mapping) {
          return {
            ok: false,
            error:
              e instanceof Error
                ? e.message
                : "Could not parse this CSV. Map the columns below.",
            needsMapping: true,
            detectedProvider: detectBankProvider(headers),
          };
        }
        return { ok: false, error: e instanceof Error ? e.message : "Parse failed" };
      }

      // Prefer the adapter we actually used; do not rewrite companies.bank_provider.
      const accountProvider = importProvider;
      const account = await getOrCreateBankAccount(
        companyId,
        accountProvider,
        accountProvider === resolved.provider ? resolved.bankName : null,
      );
      const { inserted, skipped, skippedNonGbp, categorisedByRules, suggestions } = await ingestBankRows(
        companyId,
        [{ accountId: account.id, rows }],
      );

      if (
        importProvider === "other" &&
        mapping &&
        isGenericCsvMapping(mapping)
      ) {
        await saveBankAccountCsvMapping(companyId, account.id, mapping);
      }

      const matchedColumns =
        isPresetBankProviderId(importProvider)
          ? getMatchedColumnLabels(importProvider, rawHeaders)
          : [];

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.import",
        entityType: "bank_account",
        entityId: account.id,
        meta: {
          provider: accountProvider,
          usedProvider: importProvider,
          inserted,
          skipped,
          skippedNonGbp,
          categorisedByRules,
          suggested: suggestions.length,
        },
      });

      return {
        ok: true,
        id: account.id,
        inserted,
        skipped,
        skippedNonGbp,
        suggestions,
        usedProvider: importProvider,
        matchedColumns,
        detectedProvider: detected,
      };
    },
    { paths: ["/transactions"] },
  );
}

/** @deprecated Use importBankCsv. */
export async function importStarlingCsv(formData: FormData) {
  return importBankCsv(formData);
}

export async function runSuggestMatches(): Promise<
  ActionResult & { suggestions?: SuggestedMatch[] }
> {
  return mutateWide(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      const suggestions = await suggestMatches(companyId);
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.suggest",
        meta: { count: suggestions.length },
      });
      return { ok: true, suggestions };
    },
    { paths: ["/transactions"] },
  );
}

export async function confirmBankMatch(matchId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        await confirmMatch(companyId, matchId);
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
      return { ok: true, id: matchId };
    },
    {
      audit: {
        action: "bank.confirm_match",
        entityType: "reconciliation_match",
        entityId: matchId,
      },
      paths: ["/transactions", "/invoices", "/reimbursements", "/expenses"],
    },
  );
}

export async function findReimbursementBankMatchesAction(
  reimbursementId: string,
): Promise<
  | { ok: true; matches: ReimbursementBankMatch[] }
  | { ok: false; error: string }
> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }
  const companyId = authz.user.companyId;

  const matches = await findReimbursementBankMatches(companyId, reimbursementId);
  return { ok: true, matches };
}

export async function confirmBankMatchesBatch(matchIds: string[]): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        await confirmMatchesBatch(companyId, matchIds);
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.confirm_match_batch",
        meta: { count: matchIds.length },
      });
      return { ok: true };
    },
    { paths: ["/transactions", "/invoices", "/reimbursements", "/expenses"] },
  );
}

export async function dismissBankMatch(matchId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        await dismissMatch(companyId, matchId);
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
      return { ok: true, id: matchId };
    },
    {
      audit: {
        action: "bank.dismiss_match",
        entityType: "reconciliation_match",
        entityId: matchId,
      },
      paths: ["/transactions"],
    },
  );
}

export async function dismissBankMatchesBatch(matchIds: string[]): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        await dismissMatchesBatch(companyId, matchIds);
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.dismiss_match_batch",
        meta: { count: matchIds.length },
      });
      return { ok: true };
    },
    { paths: ["/transactions"] },
  );
}

export async function findInvoiceBankMatches(
  invoiceId: string,
): Promise<
  | {
      ok: true;
      /** Credits that scored well enough to suggest, best first. */
      matches: InvoiceBankMatch[];
      /** Every other unlinked credit that could pay it, newest first. */
      others: InvoiceBankMatch[];
    }
  | { ok: false; error: string }
> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }
  const companyId = authz.user.companyId;

  const matches = await findBankTransactionsForInvoice(companyId, invoiceId);
  const others = await listLinkableReceiptsForInvoice(
    companyId,
    invoiceId,
    new Set(matches.map((m) => m.bankTransactionId)),
  );
  return { ok: true, matches, others };
}

export async function updateBankCategory(
  transactionId: string,
  spendingCategory: string | null,
): Promise<ActionResult> {
  const trimmed = spendingCategory?.trim() ?? "";
  const value = trimmed.length > 0 ? trimmed.slice(0, 120) : null;

  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      await updateTransactionCategory(companyId, transactionId, value);
      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "bank.update_category",
        entityType: "bank_transaction",
        entityId: transactionId,
        meta: { spendingCategory: value },
      });
      return { ok: true, id: transactionId };
    },
    { paths: ["/transactions"] },
  );
}

export async function deleteBankSpendingCategory(categoryId: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const result = await deleteUnusedBankSpendingCategory(companyId, categoryId);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, id: categoryId };
    },
    {
      audit: {
        action: "bank.delete_category",
        entityType: "bank_spending_category",
        entityId: categoryId,
      },
      paths: ["/transactions"],
    },
  );
}

export async function createBankSpendingCategoryAction(name: string): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const result = await createBankSpendingCategory(companyId, name);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true };
    },
    {
      audit: {
        action: "bank.create_category",
        entityType: "bank_spending_category",
        meta: { name },
      },
      paths: ["/transactions"],
    },
  );
}

export async function renameBankSpendingCategoryAction(
  categoryId: string,
  name: string,
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const result = await renameBankSpendingCategory(companyId, categoryId, name);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, id: categoryId };
    },
    {
      audit: {
        action: "bank.rename_category",
        entityType: "bank_spending_category",
        entityId: categoryId,
        meta: { name },
      },
      paths: ["/transactions"],
    },
  );
}

export async function explainBankCreditAction(input: {
  transactionId: string;
  matchType: string;
  incomeCategory?: string | null;
  refundCategory?: string | null;
  note?: string | null;
}): Promise<ActionResult> {
  if (!isCreditExplainType(input.matchType)) {
    return { ok: false, error: "Choose how to explain this credit" };
  }
  const matchType: CreditExplainType = input.matchType;

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        const { matchId } = await explainBankCredit(companyId, input.transactionId, {
          matchType,
          incomeCategory: input.incomeCategory,
          refundCategory: input.refundCategory,
          note: input.note,
        });
        return { ok: true, id: matchId };
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
    },
    {
      audit: {
        action: "bank.explain_credit",
        entityType: "bank_transaction",
        entityId: input.transactionId,
        meta: {
          matchType,
          incomeCategory: input.incomeCategory ?? null,
          refundCategory: input.refundCategory ?? null,
        },
      },
      paths: ["/transactions", "/reports", "/dashboard", "/income-tax", "/year-end"],
    },
  );
}

/** Name the cost each older refund reduces, so it stops counting as income. */
export async function sortRefundsAction(input: {
  items: Array<{ bankTransactionId: string; refundCategory: string }>;
}): Promise<ActionResult & { saved?: number; skipped?: number }> {
  const items = input.items ?? [];
  if (items.length === 0) return { ok: false, error: "Choose which cost each refund reduces" };
  if (items.length > MAX_BULK_ROWS) {
    return { ok: false, error: `Sort up to ${MAX_BULK_ROWS} refunds at a time` };
  }
  if (!items.every((i) => isUuid(i.bankTransactionId))) {
    return { ok: false, error: "Bank transaction not found" };
  }

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      const result = await sortRefunds(companyId, items);
      if (!result.ok) return result;
      return { ok: true, saved: result.saved, skipped: result.skipped };
    },
    {
      audit: {
        action: "bank.sort_refunds",
        entityType: "bank_transaction",
        meta: { count: items.length },
      },
      paths: ["/transactions", "/reports", "/dashboard", "/income-tax", "/year-end"],
    },
  );
}

/** Give several bank lines the same explanation, all or nothing. Money out can be a transfer, or tax or loan. */
export async function explainBankCreditsAction(input: {
  transactionIds: string[];
  matchType: string;
  incomeCategory?: string | null;
  refundCategory?: string | null;
  note?: string | null;
}): Promise<ActionResult> {
  if (!isCreditExplainType(input.matchType)) {
    return { ok: false, error: "Choose what these transactions were" };
  }
  const matchType: CreditExplainType = input.matchType;
  const ids = [...new Set(input.transactionIds)];
  if (ids.length === 0) return { ok: false, error: "Select some transactions" };
  if (ids.length > MAX_BULK_ROWS) {
    return { ok: false, error: `Select up to ${MAX_BULK_ROWS} transactions at a time` };
  }
  if (!ids.every(isUuid)) return { ok: false, error: "Bank transaction not found" };

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        await explainBankCredits(companyId, ids, {
          matchType,
          incomeCategory: input.incomeCategory,
          refundCategory: input.refundCategory,
          note: input.note,
        });
        return { ok: true };
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
    },
    {
      audit: {
        action: "bank.explain_credit",
        entityType: "bank_transaction",
        meta: {
          count: ids.length,
          matchType,
          incomeCategory: input.incomeCategory ?? null,
          refundCategory: input.refundCategory ?? null,
        },
      },
      paths: ["/transactions", "/reports", "/dashboard", "/income-tax", "/year-end"],
    },
  );
}

export async function findExpensesForBankTransactionAction(
  bankTransactionId: string,
  query?: string,
): Promise<{ ok: true; candidates: ExpenseLinkCandidate[] } | { ok: false; error: string }> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }
  const candidates = await listExpenseCandidatesForBankTx(
    authz.user.companyId,
    bankTransactionId,
    query,
  );
  return { ok: true, candidates };
}

export async function findBankTransactionsForExpenseAction(
  expenseId: string,
  query?: string,
): Promise<{ ok: true; candidates: BankDebitLinkCandidate[] } | { ok: false; error: string }> {
  const authz = await requireActionPermission("accounts:read");
  if (!authz.ok) return authz;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }
  const candidates = await listBankDebitCandidatesForExpense(
    authz.user.companyId,
    expenseId,
    query,
  );
  return { ok: true, candidates };
}

export async function linkExpenseToBankTransactionAction(input: {
  expenseId: string;
  bankTransactionId: string;
}): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        const { matchId } = await linkExpenseToBankTx(companyId, input);
        return { ok: true, id: matchId };
      } catch (e) {
        if (e instanceof ExpenseLinkError) return { ok: false, error: e.message };
        throw e;
      }
    },
    {
      audit: {
        action: "bank.link_expense",
        entityType: "reconciliation_match",
        meta: { expenseId: input.expenseId, bankTransactionId: input.bankTransactionId },
      },
      paths: ["/transactions", "/expenses", "/dashboard"],
    },
  );
}

export async function unlinkExpenseAction(
  target: { matchId: string } | { expenseId: string },
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId, localUserId }) => {
      try {
        const unlinked = await unlinkExpenseMatch(companyId, target);
        await writeAudit({
          companyId,
          actorUserId: localUserId,
          action: "bank.unlink_expense",
          entityType: "reconciliation_match",
          entityId: unlinked.matchId,
          meta: {
            expenseId: unlinked.expenseId,
            bankTransactionId: unlinked.bankTransactionId,
          },
        });
        return { ok: true, id: unlinked.matchId };
      } catch (e) {
        if (e instanceof ExpenseLinkError) return { ok: false, error: e.message };
        throw e;
      }
    },
    { paths: ["/transactions", "/expenses", "/dashboard"] },
  );
}

export async function clearBankCreditExplanationAction(
  matchId: string,
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        await clearBankCreditExplanation(companyId, matchId);
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
      return { ok: true, id: matchId };
    },
    {
      audit: {
        action: "bank.clear_credit_explanation",
        entityType: "reconciliation_match",
        entityId: matchId,
      },
      paths: ["/transactions", "/reports", "/dashboard"],
    },
  );
}

export async function createIncomeCategoryAction(
  name: string,
): Promise<ActionResult> {
  return mutate(
    "settings:manage",
    async ({ companyId }) => {
      const result = await createIncomeCategory(companyId, name);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true };
    },
    {
      audit: {
        action: "income_category.create",
        entityType: "income_category",
        meta: { name },
      },
      paths: ["/settings", "/settings/business", "/transactions"],
    },
  );
}

export async function deleteIncomeCategoryAction(
  categoryId: string,
): Promise<ActionResult> {
  return mutate(
    "settings:manage",
    async ({ companyId }) => {
      const result = await deleteUnusedIncomeCategory(companyId, categoryId);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, id: categoryId };
    },
    {
      audit: {
        action: "income_category.delete",
        entityType: "income_category",
        entityId: categoryId,
      },
      paths: ["/settings", "/settings/business", "/transactions"],
    },
  );
}

/** Card endings for a bank account, so emailed receipts paid by them read as company paid. */
export async function updateBankAccountCardsAction(
  accountId: string,
  cards: string,
): Promise<ActionResult> {
  return mutate(
    "accounts:write",
    async ({ companyId }) => setBankAccountCards(companyId, accountId, cards),
    {
      audit: {
        action: "bank.update_account_cards",
        entityType: "bank_account",
        entityId: accountId,
      },
      paths: ["/transactions", "/expenses"],
    },
  );
}

/** What the bank screen needs to offer drawings, money put in or salary. */
export async function getOwnerExplainContextAction(): Promise<
  | { ok: true; soleTrader: boolean; people: { id: string; name: string }[] }
  | { ok: false; error: string }
> {
  const authz = await requireActionPermission("accounts:write");
  if (!authz.ok) return authz;
  const companyId = authz.user.companyId;
  if (!companyId) return { ok: false, error: "Complete onboarding first." };
  const people = await getDb()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.companyId, companyId));
  return {
    ok: true,
    soleTrader: authz.user.entityType === "sole_trader",
    people: people.map((p) => ({ id: p.id, name: p.name?.trim() || p.email })),
  };
}

/**
 * Mark bank transactions as drawings or money put in (sole trader) or as
 * salary paid to one person (limited company).
 */
export async function explainOwnerTransactionsAction(input: {
  transactionIds: string[];
  matchType: string;
  personUserId?: string | null;
  note?: string | null;
}): Promise<ActionResult> {
  if (!isOwnerExplainType(input.matchType)) {
    return { ok: false, error: "Choose what this transaction was" };
  }
  const matchType = input.matchType;
  const ids = [...new Set(input.transactionIds)];
  if (ids.length === 0) return { ok: false, error: "Select some transactions" };
  if (ids.length > MAX_BULK_ROWS) {
    return { ok: false, error: `Select up to ${MAX_BULK_ROWS} transactions at a time` };
  }
  if (!ids.every(isUuid)) return { ok: false, error: "Bank transaction not found" };

  return mutate(
    "accounts:write",
    async ({ companyId }) => {
      try {
        await explainOwnerTransactions(companyId, ids, {
          matchType,
          personUserId: input.personUserId,
          note: input.note,
        });
        return { ok: true };
      } catch (e) {
        if (e instanceof ReconciliationError) return { ok: false, error: e.message };
        throw e;
      }
    },
    {
      audit: {
        action: "bank.explain_owner_transaction",
        entityType: "bank_transaction",
        meta: { count: ids.length, matchType },
      },
      paths: ["/transactions", "/year-end"],
    },
  );
}

/**
 * The balance of a bank account at the close of a date, from a statement. The
 * year-end pack works out the balance at each period start and end from it.
 * An empty amount clears it.
 */
export async function updateBankOpeningBalanceAction(
  accountId: string,
  balanceGbp: string,
  balanceDate: string,
): Promise<ActionResult> {
  const amount = balanceGbp.trim();
  const date = balanceDate.trim();
  let pence: number | null = null;
  if (amount) {
    try {
      pence = poundsToPence(amount);
    } catch {
      return { ok: false, error: "Enter the balance in pounds, such as 1250.00." };
    }
    if (!parseIsoDate(date)) {
      return { ok: false, error: "Enter the date the balance is from." };
    }
  }
  return mutate(
    "settings:manage",
    async ({ companyId }) => {
      const [updated] = await getDb()
        .update(bankAccounts)
        .set({
          openingBalancePence: pence,
          openingBalanceDate: pence == null ? null : date,
        })
        .where(and(eq(bankAccounts.id, accountId), eq(bankAccounts.companyId, companyId)))
        .returning({ id: bankAccounts.id });
      if (!updated) return { ok: false, error: "Bank account not found." };
      return { ok: true, id: updated.id };
    },
    {
      audit: {
        action: "bank.update_opening_balance",
        entityType: "bank_account",
        entityId: accountId,
      },
      paths: ["/settings/business", "/year-end"],
    },
  );
}

export type { SuggestedMatch, InvoiceBankMatch, ExpenseLinkCandidate, BankDebitLinkCandidate };
