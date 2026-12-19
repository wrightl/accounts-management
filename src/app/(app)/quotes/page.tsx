import { Plus } from "lucide-react";
import Link from "next/link";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { listClients } from "@/lib/clients/queries";
import { listQuotePage } from "@/lib/quotes/queries";
import { getQuotesSummary } from "@/lib/quotes/summary";
import { QUOTE_STATUSES, quoteStatusLabel, type QuoteStatus } from "@/lib/quotes/status";
import { QuotesBreakdown } from "@/components/quotes/quotes-summary";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  ClearFiltersLink,
  Figure,
  ListResultsBar,
  SummaryStrip,
} from "@/components/ui/list-layout";
import { clientDisplayName } from "@/lib/clients/display";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label, Select } from "@/components/ui/form";
import { Table, THead, TBody, TR, TD } from "@/components/ui/table";
import { sortHeaders } from "@/components/ui/sortable-th";
import { ListPagination } from "@/components/ui/list-pagination";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { defineTableSort, parseTableSort, setTableSortParams } from "@/lib/table-sort";
import { PageHeader } from "@/components/ui/page-header";

/** "created" is the loaded order (newest first) and has no header. */
const SORT = defineTableSort({
  columns: ["created", "number", "version", "client", "status", "total"],
  fallback: { sort: "created", dir: "desc" },
  descFirst: ["created", "version", "total"],
});

export default async function QuotesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId } = await guardTenantPage("accounts:read");
  const canWrite = await hasPermission("accounts:write");
  const sp = await searchParams;
  const sort = parseTableSort(sp, SORT);
  const th = sortHeaders("/quotes", sp, SORT, sort);
  // Hidden inputs so applying a filter keeps the current sort.
  const sortParams = new URLSearchParams();
  setTableSortParams(sortParams, SORT, sort);

  const filters = {
    status: sp.status,
    clientId: sp.client,
  };

  const [{ rows, ...paging }, clients, summary, standing] = await Promise.all([
    listQuotePage(companyId, { ...filters, ...sort, ...parseListPaging(sp) }),
    listClients(companyId),
    getQuotesSummary(companyId, filters),
    // Key figures ignore the filters.
    getQuotesSummary(companyId, {}),
  ]);

  const filtersActive = Boolean(sp.status || sp.client);
  const sortQuery = sortParams.toString();
  const clearHref = sortQuery ? `/quotes?${sortQuery}` : "/quotes";

  return (
    <div>
      <PageHeader
        title="Quotes"
        description={
          <>
            Estimates for clients. Send a PDF, mark accepted to create an order, or capture decline
            reasons for pipeline reporting.
          </>
        }
        actions={
          canWrite ? (
            <Link href="/quotes/new" className={buttonClasses("primary")}>
              <Plus className="h-4 w-4" />
              Create quote
            </Link>
          ) : null
        }
      />

      {standing.totalCount > 0 ? (
        <SummaryStrip>
          <Figure
            label="Open pipeline"
            value={standing.pipelineGrossFormatted}
            note={`${standing.pipelineCount} draft, sent or accepted`}
          />
          <Figure
            label="Declined"
            value={standing.declinedGrossFormatted}
            note={`${standing.declinedCount} ${standing.declinedCount === 1 ? "quote" : "quotes"}`}
          />
          <Figure
            label="Expiring within 30 days"
            value={standing.expiringSoonCount}
            tone={standing.expiringSoonCount > 0 ? "warning" : undefined}
          />
        </SummaryStrip>
      ) : null}

      <FilterBar
        action="/quotes"
        resetKey={JSON.stringify(filters)}
        keep={[...sortParams]}
        className="mt-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div>
          <Label htmlFor="status">Status</Label>
          <Select id="status" name="status" defaultValue={sp.status ?? ""}>
            <option value="">All</option>
            {QUOTE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {quoteStatusLabel(status)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="client">Client</Label>
          <Select id="client" name="client" defaultValue={sp.client ?? ""}>
            <option value="">All</option>
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {clientDisplayName(client)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
          <ClearFiltersLink href={clearHref} active={filtersActive} />
        </div>
      </FilterBar>

      <div className="mt-6">
        <ListResultsBar
          count={paging.total}
          noun="quote"
          filtered={filtersActive}
          total={summary.totalGrossFormatted}
        />
        {rows.length === 0 ? (
          filtersActive ? (
            <EmptyState description="No quotes match these filters." />
          ) : (
            <EmptyState
              title="No quotes yet"
              description="Start with a quote so clients can accept work before you invoice."
              actionHref={canWrite ? "/quotes/new" : undefined}
              actionLabel={canWrite ? "Create quote" : undefined}
              actionIcon={<Plus className="h-4 w-4" />}
            />
          )
        ) : (
          <Table>
            <THead>
              <TR>
                {th("Number", "number")}
                {th("Version", "version")}
                {th("Client", "client")}
                {th("Status", "status")}
                {th("Total", "total", "end")}
              </TR>
            </THead>
            <TBody>
              {rows.map((q) => (
                <TR key={q.id}>
                  <TD>
                    <Link
                      href={`/quotes/${q.id}`}
                      className="font-medium text-foreground hover:underline"
                    >
                      {q.number}
                    </Link>
                  </TD>
                  <TD className="text-muted">{q.versionLabel}</TD>
                  <TD>{q.clientName}</TD>
                  <TD>{quoteStatusLabel(q.status as QuoteStatus)}</TD>
                  <TD className="text-right">{q.grossFormatted}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <ListPagination {...paging} href={(to) => listPageHref("/quotes", sp, to)} />
      </div>

      <QuotesBreakdown summary={summary} />
    </div>
  );
}
