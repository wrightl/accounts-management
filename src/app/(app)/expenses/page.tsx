import Link from "next/link";
import { Link2, Plus } from "lucide-react";
import { guardTenantPage, hasPermission, requireUser } from "@/lib/auth";
import { recordScopeFor, forAccountant } from "@/lib/accountant/record-scope";
import {
  findPossibleDuplicates,
  getEmailExpensesFingerprint,
  getReimbursableSummary,
  listExpensePage,
  listFounders,
} from "@/lib/expenses/queries";
import {
  EXPENSE_CATEGORIES,
  expenseStatusLabel,
  type ExpenseStatus,
} from "@/lib/expenses/categories";
import {
  expenseInboundAddress,
  getInboundAlias,
  inboundMailboxConfig,
} from "@/lib/expenses/inbound-mailbox";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { formatExpenseRef } from "@/lib/references";
import { findLocalUser } from "@/lib/users";
import { getCompany } from "@/lib/tenant";
import { ExpenseImportButton } from "@/components/expenses/expense-import-panel";
import { SetupStepBanner } from "@/components/data-onboarding/setup-step-banner";
import { ExpenseLiveRefresh } from "@/components/expenses/expense-live-refresh";
import { InboundAddressButton } from "@/components/expenses/inbound-address";
import { sortHeaders } from "@/components/ui/sortable-th";
import { EXPENSE_SORT } from "@/lib/expenses/list-sort";
import {
  expenseListHref,
  expenseListSearchParams,
  hasActiveExpenseFilters,
  parseExpenseListParams,
  resolveExpenseListDateRange,
} from "@/lib/expenses/list-params";
import { ExpenseFilters } from "@/components/expenses/expense-filters";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { getPaymentSourceSuggestions } from "@/lib/expenses/payment-source-queries";
import { paymentSourceListLabel } from "@/lib/expenses/payment-source";
import { DisplayDate } from "@/components/date-format-provider";
import {
  ClaimBulkActions,
  ClaimSelectionProvider,
  SelectAllClaims,
  SelectClaim,
} from "@/components/expenses/disallow";
import { canDisallow } from "@/lib/expenses/disallow-rules";
import { ManageLabelsButton } from "@/components/labels/manage-labels";
import { RowLabels } from "@/components/labels/row-labels";
import { RowNote } from "@/components/labels/row-note";
import { ListPagination } from "@/components/ui/list-pagination";
import { RecordQueryIcon } from "@/components/queries/record-query-icon";
import { recordQueriesFor } from "@/lib/queries/queries";
import { listLabels } from "@/lib/labels/queries";
import { PageHeader } from "@/components/ui/page-header";
import { PossibleDuplicateChip } from "@/components/expenses/possible-duplicates";
import { countPendingExpenses } from "@/lib/expenses/inbound-email";
import { Figure, ListResultsBar, SummaryStrip, ViewTabs } from "@/components/ui/list-layout";

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, role, entityType, allows } = await guardTenantPage("records:read");
  const scope = recordScopeFor(role);
  const canWrite = await hasPermission("accounts:write");
  const canRaiseQuery = allows("queries:raise");
  const user = await requireUser();
  const sp = await searchParams;
  const parsed = parseExpenseListParams(sp);

  const [localUser, settings, labels] = await Promise.all([
    findLocalUser(user.userId),
    getOrCreateCompanySettings(companyId),
    scope === "all" ? listLabels(companyId) : [],
  ]);
  const localUserId = localUser?.id ?? null;
  const params = {
    ...parsed,
    mine: parsed.mine && Boolean(localUserId) && scope === "all",
    // A link can outlive a label; a deleted one shouldn't empty the list.
    labels: scope === "all" ? parsed.labels.filter((id) => labels.some((l) => l.id === id)) : [],
  };
  const myReimbursable = params.mine;
  const dateRange = resolveExpenseListDateRange(params, settings.financialYearEndMonth);
  const filtered = hasActiveExpenseFilters(params);

  const [{ rows: listed, amountFormatted: listedTotal, ...paging }, founders, reimbSummary, pendingCount, company, emailFingerprint] = await Promise.all([
    listExpensePage(companyId, {
      q: params.q,
      from: dateRange.from,
      to: dateRange.to,
      category: params.category,
      paidByUserId: myReimbursable ? localUserId! : params.paidBy,
      billable: params.billable,
      status: myReimbursable ? "reimbursable" : params.status,
      labels: params.labels,
      sort: { sort: params.sort, dir: params.dir },
      scope,
      page: params.page,
      pageSize: params.pageSize,
    }),
    listFounders(companyId),
    getReimbursableSummary(companyId),
    // Waiting for a founder's approval; not in the pack.
    scope === "all" ? countPendingExpenses(companyId) : 0,
    getCompany(companyId),
    getEmailExpensesFingerprint(companyId),
  ]);

  const rows =
    scope === "pack"
      ? listed.map((r) => ({ ...forAccountant(r), createdByName: null }))
      : listed;

  const canMarkNotAllowed = allows("claims:correct") && entityType === "limited_company";
  const claims = canMarkNotAllowed ? listed.filter((r) => canDisallow(r.status)) : [];

  const queries = await recordQueriesFor(role, companyId, "expense", rows.map((r) => r.id));

  const pendingIds = rows.filter((r) => r.status === "pending").map((r) => r.id);
  const [paymentSources, duplicates] = await Promise.all([
    getPaymentSourceSuggestions(companyId, pendingIds),
    findPossibleDuplicates(companyId, scope === "all" ? pendingIds : []),
  ]);

  const isFounder = localUser?.role === "admin" || localUser?.role === "user";
  // Given out when someone becomes a founder, and backfilled for earlier founders.
  const inboundAlias =
    localUser && isFounder ? await getInboundAlias(localUser.id, companyId) : null;
  const legacyInboundAddress =
    inboundAlias && localUser?.expenseInboundSlug
      ? expenseInboundAddress(company.slug, localUser.expenseInboundSlug)
      : null;

  const sortHeader = sortHeaders(
    "/expenses",
    Object.fromEntries(expenseListSearchParams(params)),
    EXPENSE_SORT,
    { sort: params.sort, dir: params.dir },
  );

  return (
    <div>
      {scope === "all" ? <ExpenseLiveRefresh initialFingerprint={emailFingerprint} /> : null}
      <SetupStepBanner stepId="expenses" entityType={entityType} from={sp.from} />
      <PageHeader
        title="Expenses"
        actions={
          inboundAlias || canWrite ? (
            <>
              {/* Every founder gets an address, whether or not they can edit the books. */}
              {inboundAlias ? (
                <InboundAddressButton
                  alias={inboundAlias}
                  domain={inboundMailboxConfig().domain}
                  legacyAddress={legacyInboundAddress}
                />
              ) : null}
              {canWrite ? (
                <>
                  <ManageLabelsButton labels={labels} />
                  <ExpenseImportButton canWrite={canWrite} defaultOpen={sp.import === "1"} />
                  <Link href="/expenses/new" className={buttonClasses("primary")}>
                    <Plus className="h-4 w-4" />
                    Create expense
                  </Link>
                </>
              ) : null}
            </>
          ) : null
        }
      />

      {scope === "all" && (reimbSummary.count > 0 || pendingCount > 0) ? (
        <SummaryStrip>
          <Figure
            label="Waiting for approval"
            value={pendingCount}
            href={pendingCount > 0 ? expenseListHref(params, { mine: false, status: "pending", page: 1 }) : undefined}
            tone={pendingCount > 0 ? "warning" : undefined}
            note="Emailed or imported, to check"
          />
          <Figure
            label="Reimbursable, not yet paid back"
            value={reimbSummary.totalFormatted}
            note={
              reimbSummary.count > 0 ? (
                <>
                  {reimbSummary.count} {reimbSummary.count === 1 ? "expense" : "expenses"} ·{" "}
                  <Link
                    href="/reimbursements"
                    className="font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    Create reimbursement run
                  </Link>
                </>
              ) : (
                "Nothing owed"
              )
            }
          />
        </SummaryStrip>
      ) : null}

      {scope === "all" && localUserId ? (
        <ViewTabs
          label="Whose expenses"
          tabs={[
            { label: "All", href: expenseListHref(params, { mine: false }), current: !myReimbursable },
            {
              label: "My reimbursable",
              // Status and payer are fixed by this view, so drop them rather than hide them.
              href: expenseListHref(params, { mine: true, status: "", paidBy: "" }),
              current: myReimbursable,
            },
          ]}
        />
      ) : null}

      <div className="mt-4">
        <ExpenseFilters
          params={params}
          categories={EXPENSE_CATEGORIES}
          founders={founders.map((f) => ({ id: f.id, label: f.name || f.email }))}
          labels={scope === "all" ? labels : []}
        />
      </div>

      <div className="mt-6">
        <ListResultsBar
          count={paging.total}
          noun="expense"
          filtered={filtered || myReimbursable}
          total={listedTotal}
        />
        {rows.length === 0 ? (
          filtered || myReimbursable ? (
            <EmptyState description="No expenses match these filters." />
          ) : (
            <EmptyState
              title="No expenses yet"
              description="Log spend with Create expense, import a CSV, or email a receipt."
              actionHref={canWrite ? "/expenses/new" : undefined}
              actionLabel={canWrite ? "Create expense" : undefined}
              actionIcon={<Plus className="h-4 w-4" />}
            />
          )
        ) : (
          <ClaimSelectionProvider
            key={expenseListSearchParams(params).toString()}
            claims={claims.map((c) => ({
              id: c.id,
              status: c.status,
              spentAt: c.spentAt,
              amountPence: c.amountPence,
              paidByName: c.paidByName,
            }))}
          >
          <ClaimBulkActions openingBalancesAsAt={settings.openingBalancesAsAt} />
          <Table>
            <THead>
              <TR>
                {canMarkNotAllowed ? (
                  <TH className="w-8 pr-0">
                    <SelectAllClaims />
                  </TH>
                ) : null}
                <TH className="w-8 pr-0">
                  <span className="sr-only">Notes and queries</span>
                </TH>
                <TH className="full-only">Ref</TH>
                {sortHeader("Date", "date")}
                {sortHeader("Description", "description")}
                {sortHeader("Category", "category")}
                {sortHeader("Paid by", "paidBy")}
                {sortHeader("Created by", "createdBy", undefined, "full-only")}
                {sortHeader("Status", "status")}
                <TH>Bank</TH>
                {sortHeader("Amount", "amount", "end")}
              </TR>
            </THead>
            <TBody>
              {rows.map((e) => (
                <TR
                  key={e.id}
                  className={
                    e.status === "pending"
                      ? "bg-warning/10 hover:bg-warning/15"
                      : e.status === "disallowed"
                        ? "text-muted"
                        : undefined
                  }
                >
                  {canMarkNotAllowed ? (
                    <TD className="w-8 pr-0">
                      <SelectClaim id={e.id} label={`${formatExpenseRef(e.refNumber)} ${e.description}`} />
                    </TD>
                  ) : null}
                  <TD
                    className={
                      e.status === "pending"
                        ? "w-8 pr-0 shadow-[inset_4px_0_0_var(--color-amber-500)]"
                        : "w-8 pr-0"
                    }
                  >
                    <RowNote
                      kind="expense"
                      rowId={e.id}
                      note={e.notes}
                      shared={e.noteSharedWithAccountant}
                      canWrite={canWrite}
                    />
                    <RecordQueryIcon
                      recordKind="expense"
                      recordId={e.id}
                      queries={queries.get(e.id)}
                      canRaise={canRaiseQuery}
                    />
                  </TD>
                  <TD className="full-only whitespace-nowrap text-muted">{formatExpenseRef(e.refNumber)}</TD>
                  <TD className="text-muted"><DisplayDate value={e.spentAt} /></TD>
                  <TD>
                    <Link
                      href={`/expenses/${e.id}`}
                      className="font-medium text-foreground hover:underline"
                    >
                      {e.description}
                    </Link>
                    {e.clientName ? (
                      <span className="ml-2 text-xs text-muted">
                        {e.billable ? "Rebill → " : "For "}
                        {e.clientName}
                      </span>
                    ) : null}
                    {e.status === "pending" && e.externalSenderEmail ? (
                      <span className="block text-xs text-warning">
                        Sent by {e.externalSenderEmail}, check before approving
                      </span>
                    ) : null}
                    {duplicates.get(e.id) ? (
                      <PossibleDuplicateChip matches={duplicates.get(e.id)!} />
                    ) : null}
                    <RowLabels
                      kind="expense"
                      rowId={e.id}
                      labels={e.labels}
                      allLabels={labels}
                      canWrite={canWrite}
                    />
                  </TD>
                  <TD>{e.category ?? "—"}</TD>
                  <TD>{e.paidByName ?? "—"}</TD>
                  <TD className="full-only">{e.createdByName ?? "—"}</TD>
                  <TD>
                    {expenseStatusLabel(e.status as ExpenseStatus)}
                    {paymentSourceListLabel(paymentSources.get(e.id)) ? (
                      <span className="block text-xs text-muted">
                        {paymentSourceListLabel(paymentSources.get(e.id))}
                      </span>
                    ) : null}
                  </TD>
                  <TD>
                    {e.bankLinked ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
                        <Link2 className="h-3 w-3" aria-hidden />
                        Linked
                      </span>
                    ) : (
                      <span className="text-muted" title="Not linked to a bank transaction">
                        —
                      </span>
                    )}
                  </TD>
                  <TD className={e.status === "disallowed" ? "text-right line-through" : "text-right font-medium"}>
                    {e.amountFormatted}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          </ClaimSelectionProvider>
        )}
        <ListPagination
          {...paging}
          href={(to) => expenseListHref(params, to as Partial<typeof params>)}
        />
      </div>
    </div>
  );
}
