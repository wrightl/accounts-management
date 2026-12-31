import { homeClaimText, savedHomeClaim } from "@/lib/expenses/home";
import { mileageParts, VEHICLE_LABELS, vehicleTypeOf } from "@/lib/expenses/mileage";
import { BankSettlements } from "@/components/bank/bank-settlements";
import { DisplayDate } from "@/components/date-format-provider";
import { ReceiptPanel } from "@/components/expenses/receipt-panel";
import { RecordQueries } from "@/components/queries/record-queries";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import { listBankSettlements } from "@/lib/bank/settlements";
import { clientDisplayName } from "@/lib/clients/display";
import { expenseStatusLabel, type ExpenseStatus } from "@/lib/expenses/categories";
import type { getExpenseDetail } from "@/lib/expenses/queries";
import { formatGBP } from "@/lib/money";
import { formatExpenseRef } from "@/lib/references";
import type { Permission } from "@/lib/roles";
import { PageHeader } from "@/components/ui/page-header";

/** An expense for someone who can't edit it, limited to what the accountant pack exports. */
export async function ExpenseReadOnly({
  companyId,
  allows,
  detail,
}: {
  companyId: string;
  allows: (permission: Permission) => boolean;
  detail: NonNullable<Awaited<ReturnType<typeof getExpenseDetail>>>;
}) {
  const { expense, paidBy, client, receipts } = detail;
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
      <PageHeader backHref="/expenses" backLabel="Expenses" title={expense.description} />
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
        <ReceiptPanel expenseId={expense.id} receipts={receipts} canWrite={false} />
      </div>
      <RecordQueries companyId={companyId} allows={allows} kind="expense" recordId={expense.id} />
    </div>
  );
}
