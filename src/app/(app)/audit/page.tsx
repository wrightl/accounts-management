import { listAuditPage } from "@/lib/audit";
import { SUPPORT_ACTIONS } from "@/lib/support/access";
import { guardTenantPage } from "@/lib/auth";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { ListPagination } from "@/components/ui/list-pagination";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";
import { EmptyState } from "@/components/ui/empty-state";

/** For a page Alfa support opened (src/lib/support/access.ts): which one. */
function supportViewPath(row: { action: string; meta: unknown }): string | null {
  if (row.action !== SUPPORT_ACTIONS.view) return null;
  const path = (row.meta as { path?: unknown } | null)?.path;
  return `Support opened ${typeof path === "string" ? path : "a page"}`;
}

export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId } = await guardTenantPage("users:manage");
  const sp = await searchParams;
  const { rows, ...paging } = await listAuditPage(companyId, parseListPaging(sp));

  return (
    <div>
      <SettingsPageHeader
        title="Audit log"
        description="Sensitive changes to this company and who made them."
      />

      <div>
        {rows.length === 0 ? (
          <EmptyState description="No audit entries yet." />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>When</TH>
                <TH>Actor</TH>
                <TH>Action</TH>
                <TH>Entity</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap text-muted">
                    {r.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                  </TD>
                  <TD>{r.actorName || r.actorEmail || "—"}</TD>
                  <TD className="font-mono text-xs">{r.action}</TD>
                  <TD className="text-muted text-xs">
                    {supportViewPath(r) ?? (
                      <>
                        {r.entityType ?? "—"}
                        {r.entityId ? ` · ${r.entityId.slice(0, 8)}` : ""}
                      </>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <ListPagination {...paging} href={(to) => listPageHref("/audit", sp, to)} />
      </div>
    </div>
  );
}
