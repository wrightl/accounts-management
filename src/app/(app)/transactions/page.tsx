import { RefundsToSort } from "@/components/bank/refunds-to-sort";
import { listRefundsToSort } from "@/lib/bank/refunds-to-sort";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { recordScopeFor, forAccountant } from "@/lib/accountant/record-scope";
import { countBankAccounts, listBankTransactions } from "@/lib/bank/queries";
import { listBankAccountCards } from "@/lib/bank/company-cards";
import { getBankTransactionSummary } from "@/lib/bank/summary";
import { parseBankListParams, hasActiveBankFilters, BANK_PAGE_SIZE, resolveBankListDateRange } from "@/lib/bank/list-params";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { BankToolbar } from "@/components/bank/bank-ui";
import { SetupStepBanner } from "@/components/data-onboarding/setup-step-banner";
import { BankFilters } from "@/components/bank/bank-filters";
import {
  BankPagination,
  BankTransactionTable,
  BankViewToggle,
} from "@/components/bank/bank-list";
import { BankCardsFeed } from "@/components/bank/bank-cards-feed";
import {
  BankBulkActions,
  BankSelectionProvider,
} from "@/components/bank/bank-selection";
import {
  BankListPositionRestorer,
  NewExpenseFromBankListLink,
} from "@/components/bank/bank-list-position";
import {
  TransactionsResultsDetail,
  TransactionsSummaryStrip,
} from "@/components/bank/transactions-summary";
import { ListResultsBar } from "@/components/ui/list-layout";
import { listBankSpendingCategoriesWithUsage } from "@/lib/bank/spending-categories";
import { listIncomeCategoryNames } from "@/lib/bank/income-category-catalog";
import { EmptyState } from "@/components/ui/empty-state";
import { getDateFormat } from "@/lib/date-format.server";
import { listLabels } from "@/lib/labels/queries";
import { recordQueriesFor } from "@/lib/queries/queries";
import { PageHeader } from "@/components/ui/page-header";
import { BankFeedsStatus } from "@/components/bank-feeds/bank-feeds-status";
import { bankFeedsAccess, bankFeedsStatusLine } from "@/lib/bank/feeds/connect";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, role, entityType, allows, isDemo } = await guardTenantPage("records:read");
  const inPack = recordScopeFor(role) === "pack";
  const canRaiseQuery = allows("queries:raise");
  const canWrite = await hasPermission("accounts:write");
  const sp = await searchParams;
  const parsed = parseBankListParams(sp);

  const [settings, labels] = await Promise.all([
    getOrCreateCompanySettings(companyId),
    inPack ? [] : listLabels(companyId),
  ]);
  // A link can outlive a label; a deleted one shouldn't empty the list.
  const params = {
    ...parsed,
    labels: inPack ? [] : parsed.labels.filter((id) => labels.some((l) => l.id === id)),
  };
  const dateRange = resolveBankListDateRange(params, settings.financialYearEndMonth);

  const listFilters =
    params.view === "cards"
      ? {
          q: params.q,
          type: params.type,
          category: params.category,
          reconciliation: params.reconciliation,
          labels: params.labels,
          from: dateRange.from,
          to: dateRange.to,
          page: 1,
          pageSize: BANK_PAGE_SIZE,
        }
      : {
          q: params.q,
          type: params.type,
          category: params.category,
          reconciliation: params.reconciliation,
          labels: params.labels,
          from: dateRange.from,
          to: dateRange.to,
          page: params.page,
          pageSize: params.pageSize,
          sort: params.sort,
          dir: params.dir,
        };

  const summaryFilters = {
    q: params.q,
    type: params.type,
    category: params.category,
    reconciliation: params.reconciliation,
    labels: params.labels,
    from: dateRange.from,
    to: dateRange.to,
  };

  const [
    { rows: listedRows, total, page, pageSize, pageCount },
    summary,
    standing,
    customCategories,
    incomeCategories,
    bankAccountCount,
    accountCards,
    refundsToSort,
  ] = await Promise.all([
    listBankTransactions(companyId, { ...listFilters, scope: inPack ? "pack" : "all" }),
    getBankTransactionSummary(companyId, summaryFilters, await getDateFormat()),
    // Key figures ignore the filters: the bank balance and what's left to match overall.
    getBankTransactionSummary(companyId, {}, await getDateFormat()),
    listBankSpendingCategoriesWithUsage(companyId),
    listIncomeCategoryNames(companyId),
    countBankAccounts(companyId),
    inPack ? [] : listBankAccountCards(companyId),
    listRefundsToSort(companyId),
  ]);
  const queries = await recordQueriesFor(role, companyId, "bank_transaction", listedRows.map((r) => r.id));
  const rows = (inPack ? listedRows.map(forAccountant) : listedRows).map((r) => ({
    ...r,
    queries: queries.get(r.id),
  }));

  // Only people who can connect a feed are pointed at one.
  // People who can't manage feeds (accountants, viewers) still see how fresh the bank data is.
  const feedsAvailable = (await bankFeedsAccess(companyId)) === "available";
  const feedStatus = feedsAvailable ? await bankFeedsStatusLine(companyId) : null;
  const showFeedStatus = feedsAvailable && (canWrite ? !inPack : feedStatus !== null);

  const customCategoryNames = customCategories.map((c) => c.name);
  // Ticking rows for bulk labels and explanations; table view only.
  const selectable = canWrite && !inPack && params.view === "table";
  const selectableRows = rows.map((r) => ({
    id: r.id,
    needsExplanation: r.amountPence !== 0 && !r.reconciled,
    incoming: r.amountPence > 0,
  }));
  const showAccount = bankAccountCount > 1;

  return (
    <div>
      <SetupStepBanner stepId="bank" entityType={entityType} from={sp.from} />
      <PageHeader
        title="Transactions"
        description={
          inPack
            ? "Bank transactions and how they were matched."
            : "Import your bank statement, then match each line to an invoice or expense."
        }
        actions={
          <BankToolbar
            canWrite={canWrite}
            customCategories={customCategories}
            accountCards={accountCards}
            importOpenByDefault={sp.import === "1"}
            labels={inPack ? undefined : labels}
            isDemo={isDemo && !inPack}
          />
        }
      />

      {showFeedStatus ? (
        <BankFeedsStatus
          canManage={canWrite && !inPack}
          connected={feedStatus?.connected ?? 0}
          needsAttention={feedStatus?.needsAttention ?? false}
          lastSyncedAt={feedStatus?.lastSyncedAt?.toISOString() ?? null}
        />
      ) : null}

      <TransactionsSummaryStrip summary={standing} />

      <RefundsToSort
        className="mt-6"
        // A refund in a locked period can't be sorted, so it doesn't prompt; the filter still finds it.
        rows={refundsToSort.filter((r) => !r.locked)}
        canWrite={canWrite && !inPack}
        showAllHref={
          params.reconciliation === "refund_to_sort" ? undefined : "/transactions?reconciliation=refund_to_sort"
        }
      />

      <div className="mt-6">
        <div>
          <BankFilters params={params} customCategories={customCategoryNames} labels={inPack ? [] : labels} />

          <BankSelectionProvider
            key={JSON.stringify(params)}
            rows={selectable ? selectableRows : []}
          >
            <ListResultsBar
              className="mt-6 mb-0"
              count={total}
              noun="transaction"
              filtered={hasActiveBankFilters(params)}
              detail={<TransactionsResultsDetail summary={summary} />}
              actions={
                <>
                  {selectable ? (
                    <BankBulkActions allLabels={labels} incomeCategories={incomeCategories} />
                  ) : null}
                  <BankViewToggle params={params} />
                </>
              }
            />

            <div className="mt-4">
              {rows.length === 0 ? (
                hasActiveBankFilters(params) ? (
                  <EmptyState description="No transactions match these filters." />
                ) : (
                  <EmptyState
                    title="No transactions imported yet"
                    description="Export a CSV from your bank, then use Import above to match payments to invoices."
                  />
                )
              ) : params.view === "cards" ? (
                <BankCardsFeed
                  initialRows={rows}
                  initialPage={page}
                  pageCount={pageCount}
                  total={total}
                  filters={{
                    q: params.q,
                    type: params.type,
                    category: params.category,
                    reconciliation: params.reconciliation,
                    labels: params.labels,
                    from: dateRange.from,
                    to: dateRange.to,
                  }}
                  customCategories={customCategoryNames}
                  incomeCategories={incomeCategories}
                  allLabels={labels}
                  canWrite={canWrite}
                  canRaiseQuery={canRaiseQuery}
                  showAccount={showAccount}
                />
              ) : (
                <BankTransactionTable
                  params={params}
                  rows={rows}
                  customCategories={customCategoryNames}
                  incomeCategories={incomeCategories}
                  allLabels={labels}
                  canWrite={canWrite}
                  canRaiseQuery={canRaiseQuery}
                  showAccount={showAccount}
                  selectable={selectable}
                />
              )}
            </div>
          </BankSelectionProvider>

          {params.view === "table" ? (
            <BankPagination
              params={params}
              total={total}
              page={page}
              pageSize={pageSize}
              pageCount={pageCount}
            />
          ) : null}
        </div>
      </div>

      {canWrite ? (
        <p className="mt-6 text-sm text-muted">
          Paid for something from a personal account?{" "}
          <NewExpenseFromBankListLink
            params={{ status: "reimbursable" }}
            className="text-foreground underline underline-offset-2 hover:no-underline"
          >
            Add it as a reimbursable expense
          </NewExpenseFromBankListLink>
          .
        </p>
      ) : null}
      <BankListPositionRestorer />
    </div>
  );
}
