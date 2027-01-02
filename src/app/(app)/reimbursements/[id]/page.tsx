import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import { RecordQueries } from "@/components/queries/record-queries";
import { getReimbursementDetail } from "@/lib/reimbursements/queries";
import { canEditReimbursement } from "@/lib/reimbursements/status";
import { listBankSettlements } from "@/lib/bank/settlements";
import { BankSettlements } from "@/components/bank/bank-settlements";
import { ReimbursementActions } from "@/components/reimbursements/actions";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { DisplayDate } from "@/components/date-format-provider";
import { formatGBP } from "@/lib/money";
import { formatExpenseRef, formatReimbursementRef } from "@/lib/references";
import { PageHeader } from "@/components/ui/page-header";

export default async function ReimbursementDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { companyId, role, allows } = await guardTenantPage("records:read");
  const canWrite = await hasPermission("accounts:write");
  const { id } = await params;

  const [detail, settlements] = await Promise.all([
    getReimbursementDetail(companyId, id, recordScopeFor(role)),
    listBankSettlements(companyId, { reimbursementId: id }),
  ]);
  if (!detail) notFound();

  return (
    <div>
      <PageHeader
        backHref="/reimbursements"
        backLabel="Reimbursements"
        title={detail.payee.name || detail.payee.email}
        titleAddon={
          canWrite && canEditReimbursement(detail.reimbursement.status) ? (
            <Link
              href={`/reimbursements/${detail.reimbursement.id}/edit`}
              className={buttonClasses("ghost", "size-9 shrink-0 px-0")}
              aria-label="Edit reimbursement run"
            >
              <Pencil className="h-4 w-4" />
            </Link>
          ) : null
        }
        description={
          <>
            <p>
              {formatReimbursementRef(detail.reimbursement.refNumber)} ·{" "}
              <span className="capitalize">{detail.reimbursement.status}</span>
              {detail.reimbursement.paidAt
                ? <> · Paid <DisplayDate value={detail.reimbursement.paidAt} /></>
                : detail.reimbursement.reimbursementDate
                  ? <> · Reimbursement date <DisplayDate value={detail.reimbursement.reimbursementDate} /></>
                  : null}
            </p>
            {detail.reimbursement.reference ? (
              <p className="mt-2 text-sm">
                Bank reference:{" "}
                <span className="font-medium text-foreground">
                  {detail.reimbursement.reference}
                </span>
              </p>
            ) : detail.reimbursement.status === "pending" ? (
              <p className="mt-2 text-sm">
                Add a bank payment reference when creating the run, then use it on the transfer.
              </p>
            ) : null}
          </>
        }
      />

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <CardTitle>Total</CardTitle>
          <CardValue>{detail.totalFormatted}</CardValue>
        </Card>
        {detail.disallowedPence > 0 ? (
          <>
            <Card>
              <CardTitle>Allowed</CardTitle>
              <CardValue>{formatGBP(detail.reimbursement.totalPence - detail.disallowedPence)}</CardValue>
            </Card>
            <Card>
              <CardTitle>Not allowed</CardTitle>
              <CardValue>{formatGBP(detail.disallowedPence)}</CardValue>
            </Card>
          </>
        ) : null}
      </div>
      {detail.disallowedPence > 0 ? (
        <p className="mt-3 text-sm text-muted">
          Some of these claims have since been marked as not allowed, so{" "}
          {formatGBP(detail.disallowedPence)} became money{" "}
          {detail.payee.name || detail.payee.email} owes the company. Their director&apos;s loan shows
          what is left to pay back.
        </p>
      ) : null}

      <BankSettlements settlements={settlements} className="mt-6" />

      <div className="mt-6">
        <ReimbursementActions
          id={detail.reimbursement.id}
          status={detail.reimbursement.status}
          reimbursementDate={detail.reimbursement.reimbursementDate}
          canWrite={canWrite}
        />
      </div>

      <div className="mt-8">
        <h2 className="mb-3 font-display text-lg font-semibold">Expenses</h2>
        <Table>
          <THead>
            <TR>
              <TH>Ref</TH>
              <TH>Date</TH>
              <TH>Description</TH>
              <TH>Category</TH>
              <TH className="text-right">Amount</TH>
            </TR>
          </THead>
          <TBody>
            {detail.items.map((i) => (
              <TR key={i.itemId}>
                <TD className="whitespace-nowrap text-muted">
                  {formatExpenseRef(i.expense.refNumber)}
                </TD>
                <TD className="text-muted"><DisplayDate value={i.expense.spentAt} /></TD>
                <TD>
                  <Link
                    href={`/expenses/${i.expense.id}`}
                    className="text-foreground hover:underline"
                  >
                    {i.expense.description}
                  </Link>
                  {i.expense.status === "disallowed" ? (
                    <span className="block text-xs text-warning">Not allowed</span>
                  ) : null}
                </TD>
                <TD>{i.expense.category ?? "—"}</TD>
                <TD className="text-right">{i.expense.amountFormatted}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>

      <RecordQueries
        companyId={companyId}
        allows={allows}
        kind="reimbursement"
        recordId={detail.reimbursement.id}
      />
    </div>
  );
}
