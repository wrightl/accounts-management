import { mileagePolicyOf } from "@/lib/expenses/mileage";
import { listMileageClaimed, mileageOwnerId } from "@/lib/expenses/mileage-claimed";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { listClients } from "@/lib/clients/queries";
import { recordScopeFor } from "@/lib/accountant/record-scope";
import { DisallowClaimButton, RestoreClaimButton } from "@/components/expenses/disallow";
import { UnsettleClaimButton } from "@/components/ledger/old-claims";
import { ExpenseReadOnly } from "@/components/expenses/expense-read-only";
import { canDisallow } from "@/lib/expenses/disallow-rules";
import { RecordQueries } from "@/components/queries/record-queries";
import { findPossibleDuplicates, getExpenseDetail, listFounders } from "@/lib/expenses/queries";
import { expenseStatusLabel, type ExpenseStatus } from "@/lib/expenses/categories";
import { getReimbursementForExpense } from "@/lib/reimbursements/queries";
import { listBankSettlements } from "@/lib/bank/settlements";
import { BankSettlements } from "@/components/bank/bank-settlements";
import {
  LinkBankTransactionButton,
  UnlinkExpenseButton,
} from "@/components/bank/expense-link-dialog";
import { isExpenseLinkable } from "@/lib/bank/expense-link";
import { periodLockError } from "@/lib/period-lock";
import { formatExpenseRef } from "@/lib/references";
import { ExpenseForm } from "@/components/expenses/expense-form";
import { ReceiptPanel } from "@/components/expenses/receipt-panel";
import { EXPENSE_LIST_COOKIE, expenseListReturnHref } from "@/lib/expenses/list-params";
import {
  ExpenseAmountCard,
  ExpenseSummaryProvider,
  ExpenseTitle,
} from "@/components/expenses/expense-summary";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { expenseOriginalAmount, needsAmountCheck } from "@/lib/expenses/currency";
import { getExpenseRebill, listOrderOptions } from "@/lib/profitability/queries";
import { getPaymentSourceSuggestion } from "@/lib/expenses/payment-source-queries";
import { paymentSourceSummary } from "@/lib/expenses/payment-source";
import { formatInstantDateTime } from "@/lib/dates";
import { getInboundEmailSummary } from "@/lib/expenses/inbound-email";
import { EmailBodyPanel } from "@/components/expenses/email-body-panel";
import { PossibleDuplicateList } from "@/components/expenses/possible-duplicates";
import { DisplayDate } from "@/components/date-format-provider";
import { getDateFormat } from "@/lib/date-format.server";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";

export default async function ExpenseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ receiptUploadFailed?: string; bankLinkFailed?: string }>;
}) {
  const { companyId, role, allows } = await guardTenantPage("records:read");
  const scope = recordScopeFor(role);
  const canWrite = await hasPermission("accounts:write");
  const { id } = await params;
  const { receiptUploadFailed, bankLinkFailed } = await searchParams;

  const detail = await getExpenseDetail(companyId, id, scope);
  if (!detail) notFound();

  const unsettle =
    detail.expense.status === "in_opening_balance" && allows("books:lock") ? (
      <UnsettleClaimButton expenseId={id} />
    ) : null;

  // Not the edit form: that is sent every client and order, which the pack doesn't include.
  if (scope === "pack") {
    return (
      <ExpenseReadOnly companyId={companyId} allows={allows} detail={detail} unsettle={unsettle} />
    );
  }

  const listHref = expenseListReturnHref((await cookies()).get(EXPENSE_LIST_COOKIE)?.value);
  const emailPanel = async (job: Awaited<ReturnType<typeof getInboundEmailSummary>> | null) =>
    job ? (
      <EmailBodyPanel
        expenseId={id}
        email={{
          fromEmail: job.fromEmail,
          subject: job.subject,
          receivedAt: formatInstantDateTime(job.createdAt, await getDateFormat()),
          hasHtml: job.hasHtml,
          hasText: job.hasText,
        }}
      />
    ) : null;
  const loadInboundJob = () =>
    detail.expense.inboundEmailJobId
      ? getInboundEmailSummary(companyId, detail.expense.inboundEmailJobId)
      : null;

  if (detail.expense.status === "in_opening_balance") {
    return (
      <ExpenseReadOnly
        companyId={companyId}
        allows={allows}
        detail={detail}
        listHref={listHref}
        unsettle={unsettle}
        canWriteReceipts={canWrite}
      >
        {await emailPanel(await loadInboundJob())}
      </ExpenseReadOnly>
    );
  }

  if (detail.expense.status === "disallowed") {
    const [run, job] = await Promise.all([
      getReimbursementForExpense(companyId, id),
      loadInboundJob(),
    ]);
    return (
      <ExpenseReadOnly
        companyId={companyId}
        allows={allows}
        detail={detail}
        listHref={listHref}
        run={run}
        restore={allows("claims:correct") ? <RestoreClaimButton expenseId={id} /> : null}
      >
        {await emailPanel(job)}
      </ExpenseReadOnly>
    );
  }

  const mileageOwner = await mileageOwnerId(companyId);
  const [founders, clients, orders, rebill, linkedRun, settings, settlements, mileageClaimed] = await Promise.all([
    listFounders(companyId),
    listClients(companyId),
    listOrderOptions(companyId),
    getExpenseRebill(companyId, id),
    getReimbursementForExpense(companyId, id),
    getOrCreateCompanySettings(companyId),
    listBankSettlements(companyId, { expenseId: id }),
    listMileageClaimed(companyId, mileageOwner, { excludeExpenseId: id }),
  ]);

  const isPending = detail.expense.status === "pending";
  const [paymentSuggestion, inboundJob, duplicates] = await Promise.all([
    isPending ? getPaymentSourceSuggestion(companyId, id) : null,
    loadInboundJob(),
    isPending ? findPossibleDuplicates(companyId, [id]) : null,
  ]);
  const paymentSource = paymentSuggestion ? paymentSourceSummary(paymentSuggestion) : null;
  const askedHowPaid =
    Boolean(inboundJob?.paymentQuestionSentAt) && !detail.expense.statedPaymentSource;

  const externalSender = detail.expense.externalSenderEmail;
  const payeeId = detail.expense.paidByUserId;
  const booksLocked = settlements.some((s) =>
    Boolean(periodLockError(settings.booksLockedThrough, s.bookedAt)),
  );
  const canLinkBank =
    canWrite && settlements.length === 0 && isExpenseLinkable(detail.expense);
  const originalAmount = expenseOriginalAmount(detail.expense);

  const canMarkNotAllowed =
    allows("claims:correct") &&
    settings.entityType === "limited_company" &&
    canDisallow(detail.expense.status);

  return (
    <ExpenseSummaryProvider
      initialDescription={detail.expense.description}
      initialPence={detail.expense.amountPence}
      initialOriginal={originalAmount}
    >
      <PageHeader
        backHref={listHref}
        backLabel="Expenses"
        title={<ExpenseTitle fallback={detail.expense.description} />}
        description={
          <>
            {formatExpenseRef(detail.expense.refNumber)}
            {" · "}
            {expenseStatusLabel(detail.expense.status as ExpenseStatus)}
            {detail.expense.spentAt ? <> · <DisplayDate value={detail.expense.spentAt} /></> : null}
            {detail.paidBy ? ` · Paid by ${detail.paidBy.name || detail.paidBy.email}` : null}
          </>
        }
        className="mb-6"
      />

      {detail.expense.status === "pending" && (
        <Callout tone="warning" className="mb-6">
          Submitted by email. Review the details and attachments, then approve or reject.
          {detail.submitter ? (
            <span className="mt-1 block">
              {externalSender
                ? `Sent to ${detail.submitter.name || detail.submitter.email}'s address`
                : `From ${detail.submitter.name || detail.submitter.email}`}
            </span>
          ) : null}
          {externalSender ? (
            <span className="mt-1 block font-medium">
              {externalSender === detail.submitter?.email.toLowerCase()
                ? `It says it is from ${externalSender}, but we couldn't confirm the email really came from them. Check it is genuine before approving.`
                : `It was sent by ${externalSender}, not by them. Check it is genuine before approving.`}
            </span>
          ) : null}
          <PossibleDuplicateList matches={duplicates?.get(id) ?? []} />
        </Callout>
      )}

      {paymentSource && (paymentSource.notes.length > 0 || askedHowPaid) ? (
        <Callout tone={paymentSource.conflict ? "warning" : "info"} className="mb-6">
          <p className="font-medium">
            {paymentSource.conflict
              ? "The clues about how this was paid disagree. Check before approving."
              : paymentSource.suggestion === "personal"
                ? "Looks like the sender paid personally, so it is set to approve as Reimbursable."
                : paymentSource.suggestion === "company"
                  ? "Looks like the company paid, so it is set to approve as Company paid."
                  : "We don't know yet how this was paid."}
          </p>
          {paymentSource.notes.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {paymentSource.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
          {askedHowPaid ? (
            <p className="mt-1 text-muted">
              We emailed the sender to ask how they paid. Their answer will show here.
            </p>
          ) : null}
        </Callout>
      ) : null}

      {originalAmount && detail.expense.status === "pending" ? (
        <Callout tone="warning" className="mb-6">
          {needsAmountCheck(detail.expense)
            ? `The receipt is in ${originalAmount.currency}, and this expense was saved with one amount for both the receipt and GBP. Check both amounts before approving. If the receipt is actually in sterling, set the currency to GBP.`
            : `The receipt is in ${originalAmount.currency}. The GBP amount is converted at the Bank of England rate; change it to what your bank charged if you know it. If the receipt is actually in sterling, set the currency to GBP.`}
        </Callout>
      ) : null}

      {receiptUploadFailed && (
        <Callout tone="warning" className="mb-6">
          Expense saved, but receipt upload failed: {decodeURIComponent(receiptUploadFailed)}.
          Upload the receipt below.
        </Callout>
      )}

      {detail.expense.status === "reimbursable" && !linkedRun && payeeId && (
        <Callout className="mb-6">
          This expense is owed back to the founder.{" "}
          <Link
            href={`/reimbursements?payee=${payeeId}&expense=${detail.expense.id}`}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            Add to a reimbursement run
          </Link>
        </Callout>
      )}

      {linkedRun && (
        <Callout className="mb-6">
          On reimbursement run for {linkedRun.payeeLabel}
          {linkedRun.status === "paid" && linkedRun.paidAt
            ? <> · paid <DisplayDate value={linkedRun.paidAt} /></>
            : ` · ${linkedRun.status}`}
          .{" "}
          <Link
            href={`/reimbursements/${linkedRun.reimbursementId}`}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            View run ({linkedRun.totalFormatted})
          </Link>
        </Callout>
      )}

      {bankLinkFailed && (
        <Callout tone="warning" className="mb-6">
          Expense saved, but it couldn&apos;t be linked to the bank transaction: {bankLinkFailed}
        </Callout>
      )}

      <BankSettlements
        settlements={settlements}
        action={
          canWrite && !booksLocked ? <UnlinkExpenseButton expenseId={detail.expense.id} /> : null
        }
      />

      {canLinkBank && (
        <Callout className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <span className="text-muted">Not linked to a bank transaction yet.</span>
          <LinkBankTransactionButton expenseId={detail.expense.id} />
        </Callout>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <ExpenseAmountCard />
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-2">
        <ExpenseForm
          listHref={listHref}
          // Remount when the status changes (e.g. a pending email expense is
          // approved, or the sender answers how they paid) so the form's status
          // state re-derives from the saved row.
          key={`${detail.expense.id}:${detail.expense.status}:${paymentSource?.suggestedStatus ?? ""}`}
          mode="edit"
          expense={detail.expense}
          founders={founders}
          clients={clients}
          orders={orders}
          rebilledOn={rebill}
          linkedToBank={settlements.length > 0}
          receiptCount={detail.receipts.length}
          suggestedApproveStatus={paymentSource?.suggestedStatus ?? null}
          canWrite={canWrite}
          mileagePolicy={mileagePolicyOf(settings)}
          soleTrader={settings.entityType === "sole_trader"}
          mileageClaimed={mileageClaimed}
          defaultDriverId={mileageOwner ?? detail.expense.createdByUserId}
          vatRegistered={settings.vatRegistered}
          defaultVatRate={settings.vatRegistered ? settings.defaultVatRate : 0}
        />
        <div className="space-y-10">
          <ReceiptPanel
            expenseId={detail.expense.id}
            receipts={detail.receipts}
            canWrite={canWrite}
          />
          {await emailPanel(inboundJob)}
          {canMarkNotAllowed ? (
            <DisallowClaimButton
              claim={{
                id,
                status: detail.expense.status,
                spentAt: detail.expense.spentAt,
                amountPence: detail.expense.amountPence,
                paidByName: detail.paidBy ? detail.paidBy.name || detail.paidBy.email : null,
              }}
              openingBalancesAsAt={settings.openingBalancesAsAt}
            />
          ) : null}
        </div>
      </div>

      <RecordQueries companyId={companyId} allows={allows} kind="expense" recordId={detail.expense.id} />
    </ExpenseSummaryProvider>
  );
}
