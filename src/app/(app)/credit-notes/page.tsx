import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { QueryCell, QueryHeaderCell } from "@/components/queries/query-cells";
import { recordQueriesFor } from "@/lib/queries/queries";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import { listCreditNotePage } from "@/lib/credit-notes/queries";
import { CreditNoteStatusBadge } from "@/components/credit-notes/credit-note-status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ListResultsBar } from "@/components/ui/list-layout";
import { Table, THead, TBody, TR, TD } from "@/components/ui/table";
import { sortHeaders } from "@/components/ui/sortable-th";
import { ListPagination } from "@/components/ui/list-pagination";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { defineTableSort, parseTableSort } from "@/lib/table-sort";
import { DisplayDate } from "@/components/date-format-provider";
import { PageHeader } from "@/components/ui/page-header";
import { Term } from "@/components/ui/term";

/** "created" is the loaded order (newest first) and has no header. */
const SORT = defineTableSort({
  columns: ["created", "number", "client", "invoice", "status", "issued", "total"],
  fallback: { sort: "created", dir: "desc" },
  descFirst: ["created", "issued", "total"],
});

export default async function CreditNotesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, role, allows } = await guardTenantPage("records:read");
  const canRaiseQuery = allows("queries:raise");
  const sp = await searchParams;
  const sort = parseTableSort(sp, SORT);
  const th = sortHeaders("/credit-notes", sp, SORT, sort);
  const { rows, ...paging } = await listCreditNotePage(companyId, {
    scope: recordScopeFor(role),
    ...sort,
    ...parseListPaging(sp),
  });
  const queries = await recordQueriesFor(role, companyId, "credit_note", rows.map((r) => r.id));
  const showQueries = canRaiseQuery || queries.size > 0;

  return (
    <div>
      <PageHeader
        backHref="/invoices"
        backLabel="Invoices"
        title={<Term id="creditNotes" />}
        description="Corrections and refunds against invoices you've already sent."
      />

      <div className="mt-6">
        <ListResultsBar count={paging.total} noun="credit note" filtered={false} total={paging.totalFormatted}
          notInTotal={paging.voidCount > 0 ? `${paging.voidCount} void` : undefined}
        />
        {rows.length === 0 ? (
          <EmptyState
            title="No credit notes yet"
            description="To credit all or part of an invoice, open it and choose Raise credit note."
          />
        ) : (
          <Table>
            <THead>
              <TR>
                {showQueries ? <QueryHeaderCell /> : null}
                {th("Number", "number")}
                {th("Client", "client")}
                {th("Invoice", "invoice")}
                {th("Status", "status")}
                {th("Issue date", "issued")}
                {th("Total", "total", "end")}
              </TR>
            </THead>
            <TBody>
              {rows.map((cn) => (
                <TR key={cn.id}>
                  {showQueries ? (
                    <QueryCell kind="credit_note" id={cn.id} queries={queries.get(cn.id)} canRaise={canRaiseQuery} />
                  ) : null}
                  <TD>
                    <Link href={`/credit-notes/${cn.id}`} className="font-medium hover:underline">
                      {cn.number}
                    </Link>
                  </TD>
                  <TD>{cn.clientName}</TD>
                  <TD>
                    <Link href={`/invoices/${cn.invoiceId}`} className="hover:underline">
                      {cn.invoiceNumber}
                    </Link>
                  </TD>
                  <TD>
                    <CreditNoteStatusBadge status={cn.status} />
                  </TD>
                  <TD><DisplayDate value={cn.issueDate} /></TD>
                  <TD className="text-right">{cn.grossFormatted}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <ListPagination {...paging} href={(to) => listPageHref("/credit-notes", sp, to)} />
      </div>
    </div>
  );
}
