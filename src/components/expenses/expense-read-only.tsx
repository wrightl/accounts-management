import Link from "next/link";
import { homeClaimText, savedHomeClaim } from "@/lib/expenses/home";
import { mileageParts, VEHICLE_LABELS, vehicleTypeOf } from "@/lib/expenses/mileage";
import { BankSettlements } from "@/components/bank/bank-settlements";
import { DisplayDate } from "@/components/date-format-provider";
import { ReceiptPanel } from "@/components/expenses/receipt-panel";
import { RecordQueries } from "@/components/queries/record-queries";
import { Callout } from "@/components/ui/callout";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import { listBankSettlements } from "@/lib/bank/settlements";
import { clientDisplayName } from "@/lib/clients/display";
import { expenseStatusLabel, type ExpenseStatus } from "@/lib/expenses/categories";
import type { getExpenseDetail } from "@/lib/expenses/queries";
import { formatGBP } from "@/lib/money";
import { formatExpenseRef } from "@/lib/references";
import type { getReimbursementForExpense } from "@/lib/reimbursements/queries";
import type { Permission } from "@/lib/roles";
import { PageHeader } from "@/components/ui/page-header";

/**
 * An expense that can't be edited: for an accountant, limited to what the
 * accountant pack exports, and for everyone once a claim is marked as not
 * allowed or as included in the opening balances.
 */
export async function ExpenseReadOnly({
  companyId,
  allows,
  detail,
  listHref = "/expenses",
  run,
  restore,
  unsettle,
  canWriteReceipts = false,
  children,
}: {
  companyId: string;
  allows: (permission: Permission) => boolean;
  detail: NonNullable<Awaited<ReturnType<typeof getExpenseDetail>>>;
  listHref?: string;
  /** The paid reimbursement it was on, when it is a claim that isn't allowed. */
  run?: Awaited<ReturnType<typeof getReimbursementForExpense>>;
  /** Shown beside a claim that isn't allowed, for someone who can restore it. */
  restore?: React.ReactNode;
  /** Shown beside a claim included in the opening balances, for someone who can put it back. */
  unsettle?: React.ReactNode;
  canWriteReceipts?: boolean;
  /** Shown under the receipts. */
  children?: React.ReactNode;
}) {
  const { expense, paidBy, client, receipts, disallowedByName } = detail;
  const settlements = await listBankSettlements(companyId, { expenseId: expense.id });
  const fields: [string, React.ReactNode][] = [
    ["Reference", formatExpenseRef(expense.refNumber)],
    ["Date", expense.spentAt ? <DisplayDate key="date" value={expense.spentAt} /> : "—"],
    ["Category", expense.category ?? "—"],
    ["Status", expenseStatusLabel(expense.status as ExpenseStatus)],
    ["Source", expense.source],
    ["Paid by", paidBy ? paidBy.name || paidBy.email : "—"],
    ["Billable", expense.billable ? "Yes" : "No"],
    ["Client", client ? clientDisplayName(client) : "—"],
  ];
  if (expense.vatPence !== 0) fields.splice(4, 0, ["VAT", formatGBP(expense.vatPence)]);
  const homeClaim = savedHomeClaim(expense);
  if (homeClaim) fields.push(["Use of home flat rate", homeClaimText(homeClaim)]);
  if (expense.mileageMiles != null) {
    fields.push(["Miles", String(expense.mileageMiles)]);
    fields.push(["Vehicle", VEHICLE_LABELS[vehicleTypeOf(expense.vehicleType)]]);
    fields.push([
      "Mileage rate",
      expense.mileageRatePence == null
        ? "—"
        : mileageParts({
            miles: expense.mileageMiles,
            ratePence: expense.mileageRatePence,
            lowerRateMiles: expense.lowerRateMiles,
            lowerRatePence: expense.lowerRatePence,
          })
            .map((p) => `${p.miles} miles at ${p.ratePence}p`)
            .join(", "),
    ]);
  }

  return (
    <div>
      <PageHeader backHref={listHref} backLabel="Expenses" title={expense.description} />
      {expense.status === "disallowed" ? (
        <Callout tone="warning" title="Not an allowable claim" className="mt-6">
          <p className="whitespace-pre-line">{expense.disallowedReason}</p>
          <p className="mt-1 text-muted">
            Marked{disallowedByName ? ` by ${disallowedByName}` : ""}
            {expense.disallowedAt ? <> on <DisplayDate value={expense.disallowedAt} /></> : null}. It is
            left out of costs, tax and director&apos;s loans.
          </p>
          {run ? (
            <p className="mt-1">
              It was paid back to {run.payeeLabel}
              {run.paidAt ? <> on <DisplayDate value={run.paidAt} /></> : null}, so that
              became money they owe the company. Their director&apos;s loan shows what is left to pay
              back.{" "}
              <Link
                href={`/reimbursements/${run.reimbursementId}`}
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                View reimbursement
              </Link>
            </p>
          ) : null}
          {restore ? <div className="mt-3">{restore}</div> : null}
        </Callout>
      ) : null}
      {expense.status === "in_opening_balance" ? (
        <Callout title="Included in your opening balances" className="mt-6">
          <p>
            {paidBy ? paidBy.name || paidBy.email : "Someone"} paid for this personally, and what they
            were owed is in the opening director&apos;s loan balance. It still counts as a cost, but
            isn&apos;t owed on its own.
          </p>
          {unsettle ? <div className="mt-3">{unsettle}</div> : null}
        </Callout>
      ) : null}
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <CardTitle>Amount</CardTitle>
          <CardValue>{expense.amountFormatted}</CardValue>
        </Card>
      </div>
      <BankSettlements settlements={settlements} className="mt-6" />
      <div className="mt-8 grid gap-10 lg:grid-cols-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 self-start text-sm">
          {fields.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="space-y-10">
          <ReceiptPanel expenseId={expense.id} receipts={receipts} canWrite={canWriteReceipts} />
          {children}
        </div>
      </div>
      <RecordQueries companyId={companyId} allows={allows} kind="expense" recordId={expense.id} />
    </div>
  );
}
