import { mileagePolicyOf } from "@/lib/expenses/mileage";
import { cookies } from "next/headers";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { listClients } from "@/lib/clients/queries";
import { listMileageClaimed, mileageOwnerId } from "@/lib/expenses/mileage-claimed";
import { listFounders } from "@/lib/expenses/queries";
import { ExpenseForm } from "@/components/expenses/expense-form";
import { PageHeader } from "@/components/ui/page-header";
import { EXPENSE_LIST_COOKIE, expenseListReturnHref } from "@/lib/expenses/list-params";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { getReceiptOcrSettings } from "@/lib/platform-settings";
import { listOrderOptions } from "@/lib/profitability/queries";
import { getBankTransactionById } from "@/lib/bank/queries";
import { bankDebitLinkError } from "@/lib/bank/expense-link";
import { expenseCategoryForBankLabel } from "@/lib/bank/categories";
import { bankReturnHref } from "@/lib/bank/list-position";
import { formatGBP } from "@/lib/money";
import { Callout } from "@/components/ui/callout";

export default async function NewExpensePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { status, clientId, orderId, bankTransactionId, returnTo } = await searchParams;
  const { companyId, localUserId } = await guardTenantPage("accounts:write");
  const mileageOwner = await mileageOwnerId(companyId);
  const canWrite = await hasPermission("accounts:write");

  const [founders, clients, orders, settings, ocr, mileageClaimed] = await Promise.all([
    listFounders(companyId),
    listClients(companyId),
    listOrderOptions(companyId),
    getOrCreateCompanySettings(companyId),
    getReceiptOcrSettings(),
    listMileageClaimed(companyId, mileageOwner),
  ]);

  const [bankTx, bankLinkError] = bankTransactionId
    ? await Promise.all([
        getBankTransactionById(companyId, bankTransactionId),
        bankDebitLinkError(companyId, bankTransactionId),
      ])
    : [null, null];
  const payee = bankTx ? (bankTx.counterparty ?? bankTx.description ?? bankTx.reference) : null;
  const fromBankTransaction =
    bankTx && !bankLinkError
      ? {
          id: bankTx.id,
          description: payee ?? "",
          bookedAt: bankTx.bookedAt,
          amountPence: Math.abs(bankTx.amountPence),
          category: expenseCategoryForBankLabel(bankTx.spendingCategory),
          summary: [bankTx.bookedAt, formatGBP(Math.abs(bankTx.amountPence)), payee]
            .filter(Boolean)
            .join(" · "),
        }
      : null;

  const listHref = expenseListReturnHref((await cookies()).get(EXPENSE_LIST_COOKIE)?.value);
  const returnHref = bankReturnHref(returnTo);

  return (
    <div>
      <PageHeader
        backHref={returnHref ?? listHref}
        backLabel={!returnHref ? "Expenses" : returnHref.startsWith("/income-tax/") ? "Quarterly update" : "Transactions"}
        backScroll={!returnHref}
        title="Create expense"
        className="mb-6"
      />
      {bankLinkError ? (
        <Callout tone="warning" className="mb-6 max-w-2xl">
          This expense won&apos;t be linked to the bank transaction. {bankLinkError}
        </Callout>
      ) : null}
      <ExpenseForm
        listHref={listHref}
        returnHref={returnHref}
        mode="create"
        founders={founders}
        clients={clients}
        orders={orders}
        defaultOrderId={orders.some((o) => o.id === orderId) ? orderId : null}
        defaultClientId={
          orders.find((o) => o.id === orderId)?.clientId ??
          (clients.some((c) => c.id === clientId) ? clientId : null)
        }
        canWrite={canWrite}
        defaultStatus={status === "reimbursable" ? "reimbursable" : ""}
        mileagePolicy={mileagePolicyOf(settings)}
        soleTrader={settings.entityType === "sole_trader"}
        mileageClaimed={mileageClaimed}
        defaultDriverId={mileageOwner ?? localUserId}
        receiptOcrProvider={ocr.provider ?? "local"}
        receiptOcrModel={ocr.model}
        vatRegistered={settings.vatRegistered}
        defaultVatRate={settings.vatRegistered ? settings.defaultVatRate : 0}
        fromBankTransaction={fromBankTransaction}
      />
    </div>
  );
}
