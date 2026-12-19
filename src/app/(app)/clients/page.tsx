import { Plus } from "lucide-react";
import Link from "next/link";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { listClientPage } from "@/lib/clients/queries";
import { ClientImportButton } from "@/components/clients/client-import-panel";
import { SetupStepBanner } from "@/components/data-onboarding/setup-step-banner";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ListResultsBar } from "@/components/ui/list-layout";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { sortHeaders } from "@/components/ui/sortable-th";
import { ListPagination } from "@/components/ui/list-pagination";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { defineTableSort, parseTableSort } from "@/lib/table-sort";
import { PageHeader } from "@/components/ui/page-header";

const SORT = defineTableSort({
  columns: ["name", "company", "email"],
  fallback: { sort: "name", dir: "asc" },
  descFirst: [],
});

export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, entityType } = await guardTenantPage("accounts:read");
  const canWrite = await hasPermission("accounts:write");
  const sp = await searchParams;
  const sort = parseTableSort(sp, SORT);
  const th = sortHeaders("/clients", sp, SORT, sort);

  const { rows, ...paging } = await listClientPage(companyId, { ...sort, ...parseListPaging(sp) });

  return (
    <div>
      <SetupStepBanner stepId="clients" entityType={entityType} from={sp.from} />
      <PageHeader
        title="Clients"
        actions={
          canWrite ? (
            <>
              <ClientImportButton canWrite={canWrite} defaultOpen={sp.import === "1"} />
              <Link href="/clients/new" className={buttonClasses("primary")}>
                <Plus className="h-4 w-4" />
                Create client
              </Link>
            </>
          ) : null
        }
      />

      <div className="mt-6">
        <ListResultsBar count={paging.total} noun="client" filtered={false} />
        {rows.length === 0 ? (
          <EmptyState
            title="No clients yet"
            description="Add the people or companies you invoice so quotes and invoices have somewhere to go."
            actionHref={canWrite ? "/clients/new" : undefined}
            actionLabel={canWrite ? "Create client" : undefined}
            actionIcon={<Plus className="h-4 w-4" />}
          />
        ) : (
          <Table>
            <THead>
              <TR>
                {th("Name", "name")}
                {th("Company", "company")}
                {th("Email", "email")}
                <TH>Notes</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((c) => (
                <TR key={c.id}>
                  <TD>
                    <Link
                      href={`/clients/${c.id}`}
                      className="font-medium text-foreground hover:underline"
                    >
                      {c.name}
                    </Link>
                  </TD>
                  <TD className="text-muted">{c.companyName ?? "—"}</TD>
                  <TD className="text-muted">{c.email ?? "—"}</TD>
                  <TD className="max-w-xs truncate text-muted">{c.notes ?? "—"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <ListPagination {...paging} href={(to) => listPageHref("/clients", sp, to)} />
      </div>
    </div>
  );
}
