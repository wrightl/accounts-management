import Link from 'next/link';
import { Plus } from 'lucide-react';
import { guardTenantPage, hasPermission } from '@/lib/auth';
import { QueryCell, QueryHeaderCell } from '@/components/queries/query-cells';
import { recordQueriesFor } from '@/lib/queries/queries';
import { listRecurringInvoicePage } from '@/lib/invoices/recurring-queries';
import { ListPagination } from '@/components/ui/list-pagination';
import { listPageHref, parseListPaging } from '@/lib/list-paging';
import { buttonClasses } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ListResultsBar } from '@/components/ui/list-layout';
import { Table, THead, TBody, TR, TH, TD } from '@/components/ui/table';
import { DisplayDate } from '@/components/date-format-provider';
import { PageHeader } from '@/components/ui/page-header';

export default async function RecurringInvoicesPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | undefined>>;
}) {
    const { companyId, role, allows } = await guardTenantPage('records:read');
    const canWrite = await hasPermission('accounts:write');
    const canRaiseQuery = allows('queries:raise');
    const sp = await searchParams;

    const { rows, ...paging } = await listRecurringInvoicePage(companyId, parseListPaging(sp));
    const queries = await recordQueriesFor(
        role,
        companyId,
        'recurring_invoice',
        rows.map((r) => r.id),
    );
    const showQueries = canRaiseQuery || queries.size > 0;

    return (
        <div>
            <PageHeader
                title="Recurring"
                description={
                    <>
                        Monthly retainers and schedules that create invoices
                        automatically.
                    </>
                }
                actions={
                    canWrite ? (
                        <Link
                            href="/recurring-invoices/new"
                            className={buttonClasses('primary')}
                        >
                            <Plus className="h-4 w-4" />
                            Create schedule
                        </Link>
                    ) : null
                }
            />

            <div className="mt-6">
                <ListResultsBar count={paging.total} noun='recurring invoice' filtered={false} />
                {rows.length === 0 ? (
                    <EmptyState
                        title="No recurring schedules yet"
                        description="Set up a retainer or subscription, monthly, quarterly or yearly, so invoices create themselves on schedule."
                        actionHref={canWrite ? '/recurring-invoices/new' : undefined}
                        actionLabel={canWrite ? 'Create schedule' : undefined}
                        actionIcon={<Plus className="h-4 w-4" />}
                    />
                ) : (
                    <Table>
                        <THead>
                            <TR>
                                {showQueries ? <QueryHeaderCell /> : null}
                                <TH>Name</TH>
                                <TH>Client</TH>
                                <TH>Repeats</TH>
                                <TH>Next</TH>
                                <TH>On generate</TH>
                                <TH>Status</TH>
                                <TH className="text-right">Amount</TH>
                            </TR>
                        </THead>
                        <TBody>
                            {rows.map((row) => (
                                <TR key={row.id}>
                                    {showQueries ? (
                                        <QueryCell
                                            kind="recurring_invoice"
                                            id={row.id}
                                            queries={queries.get(row.id)}
                                            canRaise={canRaiseQuery}
                                        />
                                    ) : null}
                                    <TD>
                                        <Link
                                            href={`/recurring-invoices/${row.id}`}
                                            className="font-medium text-foreground hover:underline"
                                        >
                                            {row.name}
                                        </Link>
                                    </TD>
                                    <TD>{row.clientName}</TD>
                                    <TD className="text-muted">
                                        {row.scheduleLabel}
                                    </TD>
                                    <TD className="text-muted">
                                        <DisplayDate value={row.nextRunOn} />
                                    </TD>
                                    <TD className="capitalize text-muted">
                                        {row.onGenerate}
                                    </TD>
                                    <TD>
                                        <span
                                            className={
                                                row.enabled
                                                    ? 'text-foreground'
                                                    : 'text-muted'
                                            }
                                        >
                                            {row.enabled ? 'Active' : 'Paused'}
                                        </span>
                                    </TD>
                                    <TD className="text-right font-medium">
                                        {row.grossFormatted}
                                    </TD>
                                </TR>
                            ))}
                        </TBody>
                    </Table>
                )}
                <ListPagination
                    {...paging}
                    href={(to) => listPageHref('/recurring-invoices', sp, to)}
                />
            </div>
        </div>
    );
}
