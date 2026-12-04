import "server-only";
import { applyCategoryRules } from "@/lib/bank/category-rules";
import { importBankRows, suggestMatches, type SuggestedMatch } from "@/lib/bank/queries";
import type { ParsedBankRow } from "@/lib/bank/types";

/** Rows parsed for one Alfa bank account. */
export interface IngestBatch {
  accountId: string;
  rows: ParsedBankRow[];
}

export interface IngestAccountResult {
  accountId: string;
  inserted: number;
  skipped: number;
  skippedNonGbp: number;
  /** Ids of the rows this ingest added. */
  insertedIds: string[];
}

export interface IngestResult {
  accounts: IngestAccountResult[];
  inserted: number;
  skipped: number;
  skippedNonGbp: number;
  /** New payments categorised by the company's category rules. */
  categorisedByRules: number;
  /** Reconciliation suggestions across the company once the rows are in. */
  suggestions: SuggestedMatch[];
}

/**
 * Everything that happens to bank rows once they're parsed, the same for an
 * uploaded CSV and a live bank feed: insert each batch with dedupe on the
 * account's external ids (skipping non-GBP rows), categorise new payments by
 * the company's category rules, then suggest reconciliation
 * matches once for the whole company. Callers write their own audit entry,
 * since what's worth recording differs by source.
 */
export async function ingestBankRows(
  companyId: string,
  batches: IngestBatch[],
): Promise<IngestResult> {
  const accounts: IngestAccountResult[] = [];
  for (const batch of batches) {
    if (batch.rows.length === 0) {
      accounts.push({ accountId: batch.accountId, inserted: 0, skipped: 0, skippedNonGbp: 0, insertedIds: [] });
      continue;
    }
    const counts = await importBankRows(companyId, batch.accountId, batch.rows);
    accounts.push({ accountId: batch.accountId, ...counts });
  }

  const categorisedByRules = await applyCategoryRules(
    companyId,
    accounts.flatMap((a) => a.insertedIds),
  );
  const suggestions = await suggestMatches(companyId);
  return {
    categorisedByRules,
    accounts,
    inserted: sum(accounts, "inserted"),
    skipped: sum(accounts, "skipped"),
    skippedNonGbp: sum(accounts, "skippedNonGbp"),
    suggestions,
  };
}

function sum(rows: IngestAccountResult[], key: "inserted" | "skipped" | "skippedNonGbp"): number {
  return rows.reduce((total, r) => total + r[key], 0);
}
