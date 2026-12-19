import {
  hasAuditFilters,
  listAuditFilterOptions,
  listAuditPage,
  parseAuditFilters,
} from "@/lib/audit";
import { SUPPORT_ACTIONS } from "@/lib/support/access";
import { guardTenantPage } from "@/lib/auth";
import { listPageHref, parseListPaging } from "@/lib/list-paging";
import { ListPagination } from "@/components/ui/list-pagination";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Label, Select } from "@/components/ui/form";
import { FilterBar } from "@/components/ui/filter-bar";
import { ClearFiltersLink, ListResultsBar } from "@/components/ui/list-layout";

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
  const filters = parseAuditFilters(sp);
  const filtered = hasAuditFilters(filters);
  const [{ rows, ...paging }, options] = await Promise.all([
    listAuditPage(companyId, parseListPaging(sp), filters),
    listAuditFilterOptions(companyId),
  ]);
  // A link can name an action or person no longer in the log; still show what's applied.
  const actions =
    filters.action && !options.actions.includes(filters.action)
      ? [...options.actions, filters.action]
      : options.actions;
  const actors =
    filters.actorUserId && !options.actors.some((a) => a.id === filters.actorUserId)
      ? [...options.actors, { id: filters.actorUserId, label: "Unknown person" }]
      : options.actors;

  return (
    <div>
      <SettingsPageHeader
        title="Audit log"
        description="Sensitive changes to this company and who made them."
      />

      <FilterBar
        action="/audit"
        resetKey={JSON.stringify(filters)}
        className="mt-6 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div>
          <Label htmlFor="audit-actor">Who</Label>
          <Select id="audit-actor" name="actor" defaultValue={filters.actorUserId ?? ""}>
            <option value="">Anyone</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="audit-action">Action</Label>
          <Select id="audit-action" name="action" defaultValue={filters.action ?? ""}>
            <option value="">All</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="audit-from">From</Label>
          <Input id="audit-from" name="from" type="date" defaultValue={filters.from ?? ""} />
        </div>
        <div>
          <Label htmlFor="audit-to">To</Label>
          <Input id="audit-to" name="to" type="date" defaultValue={filters.to ?? ""} />
        </div>
        {filtered ? (
          <div className="flex flex-wrap items-end gap-3 sm:col-span-2 lg:col-span-4">
            <ClearFiltersLink href="/audit" active={filtered} />
          </div>
        ) : null}
      </FilterBar>

      <div className="mt-6">
        <ListResultsBar count={paging.total} noun="entry" plural="entries" filtered={filtered} />
        {rows.length === 0 ? (
          <EmptyState
            description={
              filtered ? "No audit entries match these filters." : "No audit entries yet."
            }
          />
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
