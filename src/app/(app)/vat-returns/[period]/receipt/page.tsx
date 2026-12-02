import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { guardTenantPage } from "@/lib/auth";
import { formatGBP } from "@/lib/money";
import { BOX_LABELS } from "@/lib/vat-return/review";
import { listVatReturnSubmissions } from "@/lib/vat-return/history";
import { findVatReturnPeriod } from "@/lib/vat-return/periods";
import { DisplayDate } from "@/components/date-format-provider";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { formatBox } from "@/components/vat-returns/format";

export const metadata: Metadata = { title: "VAT return receipt" };

/** HMRC's body field for each box, in box order. */
const SENT_FIELDS = [
  "vatDueSales",
  "vatDueAcquisitions",
  "totalVatDue",
  "vatReclaimedCurrPeriod",
  "netVatDue",
  "totalValueSalesExVAT",
  "totalValuePurchasesExVAT",
  "totalValueGoodsSuppliedExVAT",
  "totalAcquisitionsExVAT",
] as const;

const PAYMENT_TEXT: Record<string, string> = {
  DD: "HMRC will collect the VAT by Direct Debit.",
  BANK: "HMRC will pay the repayment into the business's bank account.",
};

export default async function VatReturnReceiptPage({ params }: { params: Promise<{ period: string }> }) {
  const { companyId } = await guardTenantPage("filing:read");
  const { period: slug } = await params;
  const period = await findVatReturnPeriod(companyId, slug);
  if (!period?.periodKey) notFound();
  const submission = (await listVatReturnSubmissions(companyId, period.periodKey)).find((s) => s.outcome === "accepted");
  if (!submission) notFound();
  const sent = submission.sent as Record<string, number>;

  return (
    <div>
      <PageHeader
        title="VAT return receipt"
        description={
          <>
            <DisplayDate value={period.periodStart} /> to <DisplayDate value={period.periodEnd} />
          </>
        }
        backHref={`/vat-returns/${slug}`}
        backLabel="VAT return"
      />
      <Card className="mt-6 max-w-2xl space-y-2 text-sm">
        <h2 className="font-display text-lg font-semibold">HMRC received this return</h2>
        <dl className="grid grid-cols-[12rem_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted">Receipt reference</dt>
          <dd className="font-medium">{submission.receiptId}</dd>
          <dt className="text-muted">Received by HMRC</dt>
          <dd>{submission.processingDate ? <DisplayDate value={new Date(submission.processingDate)} withTime /> : "—"}</dd>
          {submission.chargeRefNumber ? (
            <>
              <dt className="text-muted">Charge reference</dt>
              <dd>{submission.chargeRefNumber}</dd>
            </>
          ) : null}
          <dt className="text-muted">Submitted by</dt>
          <dd>
            {submission.submittedBy ?? "—"}, <DisplayDate value={submission.submittedAt} withTime />
          </dd>
          <dt className="text-muted">Period key</dt>
          <dd>{period.periodKey}</dd>
          {submission.correlationId ? (
            <>
              <dt className="text-muted">HMRC correlation ID</dt>
              <dd className="break-all">{submission.correlationId}</dd>
            </>
          ) : null}
          {submission.lockedThrough ? (
            <>
              <dt className="text-muted">Books locked up to</dt>
              <dd>
                <DisplayDate value={submission.lockedThrough} />
              </dd>
            </>
          ) : null}
        </dl>
        {submission.paymentIndicator && PAYMENT_TEXT[submission.paymentIndicator] ? (
          <p>{PAYMENT_TEXT[submission.paymentIndicator]}</p>
        ) : null}
      </Card>

      <section className="mt-8 max-w-2xl">
        <h2 className="font-display text-lg font-semibold">What was sent</h2>
        <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-surface">
          {SENT_FIELDS.map((field, i) => {
            const box = (i + 1) as keyof typeof BOX_LABELS;
            const value = sent[field] ?? 0;
            return (
              <li key={field} className="flex items-start gap-3 px-4 py-3">
                <span className="w-14 shrink-0 text-sm text-muted">Box {box}</span>
                <span className="flex-1 text-sm">{BOX_LABELS[box]}</span>
                <span className="text-right font-medium tabular-nums">
                  {box <= 5 ? formatGBP(Math.round(value * 100)) : formatBox(value, "pounds")}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
