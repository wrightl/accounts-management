import { Search } from "lucide-react";
import Link from "next/link";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { QueryCell, QueryHeaderCell } from "@/components/queries/query-cells";
import { recordQueriesFor } from "@/lib/queries/queries";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import {
  getReimbursementBalances,
  listReimbursementPage,
} from "@/lib/reimbursements/queries";
import { listFounders, listReimbursableExpenses } from "@/lib/expenses/queries";
import { CreateReimbursementButton } from "@/components/reimbursements/create-button";
import { ReimbursementActions } from "@/components/reimbursements/actions";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { buttonClasses } from "@/components/ui/button";
import { sortHeaders } from "@/components/ui/sortable-th";
import { ListPagination } from "@/components/ui/list-pagination";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { defineTableSort, parseTableSort, setTableSortParams } from "@/lib/table-sort";
import { DisplayDate } from "@/components/date-format-provider";
import { PageHeader } from "@/components/ui/page-header";
import { Input } from "@/components/ui/form";
import { formatReimbursementRef } from "@/lib/references";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  ClearFiltersLink,
  Figure,
  ListResultsBar,
  SummaryStrip,
  ViewTabs,
} from "@/components/ui/list-layout";
import { Label } from "@/components/ui/form";
import { formatGBP } from "@/lib/money";

const SORT = defineTableSort({
  columns: ["payee", "status", "reference", "date", "created", "total"],
  fallback: { sort: "created", dir: "desc" },
  descFirst: ["date", "created", "total"],
});


export default async function ReimbursementsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, role, allows } = await guardTenantPage("records:read");
  const scope = recordScopeFor(role);
  const inPack = scope === "pack";
  const canWrite = await hasPermission("accounts:write");
  const canRaiseQuery = allows("queries:raise");
  const sp = await searchParams;
  const runFilter = sp.filter === "paid" ? "paid" : sp.filter === "pending" ? "pending" : "all";
  const q = (sp.q ?? "").trim().slice(0, 200);
  const sort = parseTableSort(sp, SORT);
  const th = sortHeaders("/reimbursements", sp, SORT, sort);
  /** All / Pending / Paid links keep the current sort. */
  const filterHref = (filter: "all" | "pending" | "paid") => {
    const qs = new URLSearchParams(filter === "all" ? {} : { filter });
    if (q) qs.set("q", q);
    setTableSortParams(qs, SORT, sort);
    const query = qs.toString();
    return query ? `/reimbursements?${query}` : "/reimbursements";
  };

  const searchKeep = [...new URLSearchParams(filterHref(runFilter).split("?")[1] ?? "")].filter(
    ([name]) => name !== "q",
  );
  const clearSearchHref = searchKeep.length
    ? `/reimbursements?${new URLSearchParams(searchKeep)}`
    : "/reimbursements";

  // Money still owed and runs not yet paid aren't in the pack, so don't load them.
  const [{ rows: runs, totalFormatted: runsTotal, ...paging }, balances, founders, reimbursable] = await Promise.all([
    listReimbursementPage(companyId, {
      scope,
      status: runFilter === "all" ? undefined : runFilter,
      q,
      ...sort,
      ...parseListPaging(sp),
    }),
    inPack ? [] : getReimbursementBalances(companyId),
    inPack ? [] : listFounders(companyId),
    inPack ? [] : listReimbursableExpenses(companyId),
  ]);

  const queries = await recordQueriesFor(role, companyId, "reimbursement", runs.map((r) => r.id));
  const showQueries = canRaiseQuery || queries.size > 0;

  const initialPayee =
    sp.payee && founders.some((f) => f.id === sp.payee) ? sp.payee : undefined;
  const initialExpense = initialPayee
    ? reimbursable.find((e) => e.id === sp.expense && e.paidByUserId === initialPayee)
    : undefined;

  return (
    <div>
      <PageHeader
        title="Reimbursements"
        description={
          inPack
            ? "Reimbursement runs that have been paid."
            : "Batch the expenses a founder paid personally into a run, transfer the total from the business account, then mark the run paid or match it to the bank payment."
        }
        actions={
          <CreateReimbursementButton
            canWrite={canWrite}
            founders={founders}
            expenses={reimbursable}
            initialPayeeUserId={initialPayee}
            initialExpenseId={initialExpense?.id}
            defaultOpen={Boolean(initialPayee)}
          />
        }
      />

      {balances.length > 0 ? (
        <SummaryStrip>
          {balances.map((b) => (
            <Figure key={b.payeeUserId} label={`Owed to ${b.name}`} value={b.totalFormatted} />
          ))}
          {balances.length > 1 ? (
            <Figure
              label="Owed in total"
              value={formatGBP(balances.reduce((sum, b) => sum + b.totalPence, 0))}
            />
          ) : null}
        </SummaryStrip>
      ) : null}

      {inPack ? null : (
        <ViewTabs
          label="Run status"
          tabs={[
            { label: "All", href: filterHref("all"), current: runFilter === "all" },
            { label: "Pending", href: filterHref("pending"), current: runFilter === "pending" },
            { label: "Paid", href: filterHref("paid"), current: runFilter === "paid" },
          ]}
        />
      )}

      {/* A search keeps the view and sort, and goes back to the first page. */}
      <FilterBar
        action="/reimbursements"
        resetKey={q}
        keep={searchKeep}
        className="mt-4 sm:grid-cols-[minmax(0,24rem)_auto]"
      >
        <div>
          <Label htmlFor="q">Search</Label>
          <Input
            id="q"
            name="q"
            type="search"
            placeholder="REIMB ref, reference or payee…"
            defaultValue={q}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <button type="submit" className={buttonClasses("secondary")}>
            <Search className="h-4 w-4" />
            Search
          </button>
          <ClearFiltersLink href={clearSearchHref} active={Boolean(q)} />
        </div>
      </FilterBar>

      <div className="mt-6">
        <ListResultsBar
          count={paging.total}
          noun="run"
          filtered={Boolean(q) || runFilter !== "all"}
          total={runsTotal}
        />
        {runs.length === 0 ? (
          <EmptyState description="No reimbursement runs match." />
        ) : (
          <Table>
            <THead>
              <TR>
                {showQueries ? <QueryHeaderCell /> : null}
                <TH>Ref</TH>
                {th("Payee", "payee")}
                {th("Status", "status")}
                {th("Reference", "reference")}
                {th("Reimbursement date", "date")}
                {th("Created", "created")}
                {th("Total", "total", "end")}
                {canWrite ? <TH className="text-right">Actions</TH> : null}
              </TR>
            </THead>
            <TBody>
              {runs.map((r) => (
                <TR key={r.id}>
                  {showQueries ? (
                    <QueryCell kind="reimbursement" id={r.id} queries={queries.get(r.id)} canRaise={canRaiseQuery} />
                  ) : null}
                  <TD className="whitespace-nowrap text-muted">{formatReimbursementRef(r.refNumber)}</TD>
                  <TD>
                    <Link
                      href={`/reimbursements/${r.id}`}
                      className="font-medium text-foreground hover:underline"
                    >
                      {r.payeeName || r.payeeEmail}
                    </Link>
                  </TD>
                  <TD className="capitalize">{r.status}</TD>
                  <TD className="text-muted">{r.reference ?? "—"}</TD>
                  <TD className="text-muted"><DisplayDate value={r.reimbursementDate} /></TD>
                  <TD className="text-muted">
                    <DisplayDate value={r.createdAt} />
                  </TD>
                  <TD className="text-right font-medium">{r.totalFormatted}</TD>
                  {canWrite ? (
                    <TD className="text-right">
                      <ReimbursementActions
                        id={r.id}
                        status={r.status}
                        reimbursementDate={r.reimbursementDate}
                        canWrite={canWrite}
                        compact
                      />
                    </TD>
                  ) : null}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <ListPagination {...paging} href={(to) => listPageHref("/reimbursements", sp, to)} />
      </div>

    </div>
  );
}
