"use server";

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { bankAccounts, openingBalanceLines } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { todayIsoDate } from "@/lib/dates";
import { getLedgerSettings, isFinancialYearEnd } from "@/lib/ledger/queries";
import { writeOpeningBalances } from "@/lib/ledger/opening-balances";
import { mutate, mutateWide } from "@/lib/mutate";
import { invoicesOwedAt, trialBalanceContext } from "@/lib/opening-balances/queries";
import {
  applyLineChoices,
  isOpeningLineKind,
  parseTrialBalance,
  summariseTrialBalance,
  type LineChoice,
  type TrialBalanceContext,
  type TrialBalanceLine,
  type TrialBalanceSummary,
} from "@/lib/opening-balances/trial-balance";
import type { ActionResult } from "@/actions/result";

const LTD_ONLY = "Only limited companies have opening balances to import.";
const MAX_BYTES = 2 * 1024 * 1024;
const PATHS = ["/reserves", "/reserves/trial-balance", "/directors-loans", "/dividends/new", "/settings/business", "/year-end", "/dashboard"];

function readFile(formData: FormData): File | string {
  const file = formData.get("csv");
  if (!(file instanceof File) || file.size === 0) return "Choose a CSV file";
  if (file.size > MAX_BYTES) return "The CSV must be under 2 MB";
  return file;
}

export type TrialBalancePreview =
  | {
      ok: true;
      lines: TrialBalanceLine[];
      summary: TrialBalanceSummary;
      context: TrialBalanceContext;
      /** A date written in the report's title rows, if any. */
      asAtInFile: string | null;
      /** Opening balances already set, which saving will replace. */
      currentAsAt: string | null;
    }
  | { ok: false; error: string };

/** Read a trial balance and suggest what each line is. Stores nothing. */
export async function previewTrialBalance(formData: FormData): Promise<TrialBalancePreview> {
  const file = readFile(formData);
  if (typeof file === "string") return { ok: false, error: file };
  return mutateWide<TrialBalancePreview>("books:lock", async ({ companyId, entityType }) => {
    if (entityType !== "limited_company") return { ok: false, error: LTD_ONLY };
    const context = await trialBalanceContext(companyId);
    const parsed = parseTrialBalance(await file.text(), context);
    if (!parsed.ok) return parsed;
    const settings = await getLedgerSettings(companyId);
    return {
      ok: true,
      lines: parsed.lines,
      summary: summariseTrialBalance(parsed.lines),
      context,
      asAtInFile: parsed.asAtInFile,
      currentAsAt: settings.openingBalancesAsAt,
    };
  });
}

/** What Alfa's invoices say customers owed at a date, to compare with the trial balance. */
export async function invoicesOwedAtAction(
  asAt: string,
): Promise<{ ok: true; pence: number } | { ok: false; error: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asAt)) return { ok: false, error: "Enter a valid date" };
  return mutateWide<{ ok: true; pence: number } | { ok: false; error: string }>("books:lock", async ({ companyId }) => ({
    ok: true,
    pence: await invoicesOwedAt(companyId, asAt),
  }));
}

function parseChoices(raw: FormDataEntryValue | null): LineChoice[] | null {
  try {
    const value: unknown = JSON.parse(String(raw ?? "[]"));
    if (!Array.isArray(value)) return null;
    const choices: LineChoice[] = [];
    for (const c of value) {
      if (!c || typeof c !== "object" || !Number.isInteger(c.row) || !isOpeningLineKind(c.kind)) return null;
      choices.push({
        row: c.row,
        kind: c.kind,
        bankAccountId: typeof c.bankAccountId === "string" ? c.bankAccountId : null,
        directorUserId: typeof c.directorUserId === "string" ? c.directorUserId : null,
      });
    }
    return choices;
  } catch {
    return null;
  }
}

/**
 * Save a trial balance as the opening position. The file is read again here,
 * with the review screen's choices applied by row, so what's saved is what
 * the file says. It sets the opening reserves and director's loans (as the
 * opening balances form does), each matched bank account's balance, and
 * keeps every line for the accountant, replacing anything set before.
 */
export async function importTrialBalance(formData: FormData): Promise<ActionResult> {
  const file = readFile(formData);
  if (typeof file === "string") return { ok: false, error: file };
  const asAt = String(formData.get("asAt") ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asAt)) return { ok: false, error: "Enter the date the trial balance is for." };
  if (asAt >= todayIsoDate()) return { ok: false, error: "Choose a year end before today." };
  const choices = parseChoices(formData.get("choices"));
  if (!choices) return { ok: false, error: "The choices for each line couldn't be read. Reload and try again." };

  return mutate(
    "books:lock",
    async ({ companyId, localUserId, entityType }) => {
      if (entityType !== "limited_company") return { ok: false, error: LTD_ONLY };
      const settings = await getLedgerSettings(companyId);
      if (!isFinancialYearEnd(settings.financialYearEndMonth, asAt)) {
        return { ok: false, error: "Use the last day of a financial year, matching your year end in Settings." };
      }
      const context = await trialBalanceContext(companyId);
      const parsed = parseTrialBalance(await file.text(), context);
      if (!parsed.ok) return parsed;
      const lines = applyLineChoices(parsed.lines, choices, context);
      const summary = summariseTrialBalance(lines);
      if (!summary.balanced) {
        return { ok: false, error: "The debits and credits don't add up to the same total, so it can't be saved." };
      }
      if (summary.unassigned.length > 0) {
        const names = summary.unassigned.map((l) => l.accountName).join(", ");
        return { ok: false, error: `Choose the bank account or director for: ${names}.` };
      }

      await getDb().transaction(async (tx) => {
        await writeOpeningBalances(tx, {
          companyId,
          userId: localUserId,
          asAt,
          reservesPence: summary.reservesPence,
          directorBalances: summary.directorBalances,
        });
        // A bank account the last import set but this file leaves out goes back to having no
        // opening balance, rather than keeping one for a different date.
        const earlier = await tx
          .selectDistinct({ id: openingBalanceLines.bankAccountId })
          .from(openingBalanceLines)
          .where(and(eq(openingBalanceLines.companyId, companyId), eq(openingBalanceLines.kind, "bank")));
        const keep = new Set(summary.bankBalances.map((b) => b.bankAccountId));
        const dropped = earlier.flatMap((r) => (r.id && !keep.has(r.id) ? [r.id] : []));
        if (dropped.length > 0) {
          await tx
            .update(bankAccounts)
            .set({ openingBalancePence: null, openingBalanceDate: null })
            .where(and(inArray(bankAccounts.id, dropped), eq(bankAccounts.companyId, companyId)));
        }
        for (const bank of summary.bankBalances) {
          await tx
            .update(bankAccounts)
            .set({ openingBalancePence: bank.pence, openingBalanceDate: asAt })
            .where(and(eq(bankAccounts.id, bank.bankAccountId), eq(bankAccounts.companyId, companyId)));
        }
        await tx.delete(openingBalanceLines).where(eq(openingBalanceLines.companyId, companyId));
        await tx.insert(openingBalanceLines).values(
          lines.map((l, position) => ({
            companyId,
            asAt,
            position,
            accountName: l.accountName,
            accountCode: l.accountCode,
            debitPence: l.debitPence,
            creditPence: l.creditPence,
            kind: l.kind,
            bankAccountId: l.bankAccountId,
            directorUserId: l.directorUserId,
            importedByUserId: localUserId,
          })),
        );
      });

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "ledger.trial_balance_imported",
        entityType: "company",
        entityId: companyId,
        meta: {
          from: { asAt: settings.openingBalancesAsAt, reservesPence: settings.openingReservesPence },
          to: { asAt, reservesPence: summary.reservesPence },
          lines: lines.length,
          directors: summary.directorBalances,
          banks: summary.bankBalances,
        },
      });
      return { ok: true, id: companyId };
    },
    { paths: PATHS },
  );
}
