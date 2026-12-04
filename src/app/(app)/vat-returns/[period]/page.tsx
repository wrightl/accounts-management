import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { formatGBP } from "@/lib/money";
import { taxCodeDisplay } from "@/lib/tax-codes";
import { findVatReturnPeriod, getVatReturnPreparation } from "@/lib/vat-return/periods";
import { getFiledFigures, getVatReturnForFiling, listFiledPeriodErrors } from "@/lib/vat-return/filing";
import { errorThresholdPence, VAT652_URL } from "@/lib/vat-return/corrections";
import {
  boxItems,
  boxRows,
  changedBoxes,
  contributionHref,
  itemsNeedingReview,
  vatReturnBlockers,
} from "@/lib/vat-return/review";
import type { VatBox, VatContribution } from "@/lib/vat-return/calc";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { ExplainFigure } from "@/components/ui/explain-figure";
import { HowWorkedOut } from "@/components/ui/how-worked-out";
import { PageHeader } from "@/components/ui/page-header";
import { formatBox, PERIOD_STATUS_LABEL } from "@/components/vat-returns/format";
import { PreparePanel } from "@/components/vat-returns/prepare-panel";
import { SubmitPanel } from "@/components/vat-returns/submit-panel";
import { CorrectionsPanel } from "@/components/vat-returns/corrections-panel";
import { FiledComparison } from "@/components/vat-returns/filed-comparison";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import { listVatReturnSubmissions } from "@/lib/vat-return/history";
import { VAT_DECLARATION } from "@/lib/vat-return/submit";

export const metadata: Metadata = { title: "VAT return" };

const KIND_LABEL: Record<VatContribution["kind"], string> = {
  invoice: "Invoice",
  credit_note: "Credit note",
  expense: "Expense",
};

export default async function VatReturnPage({ params }: { params: Promise<{ period: string }> }) {
  const { companyId } = await guardTenantPage("filing:read");
  const { period: slug } = await params;
  const period = await findVatReturnPeriod(companyId, slug);
  if (!period) notFound();
  const [canPrepare, canSubmit] = await Promise.all([hasPermission("tax:prepare"), hasPermission("tax:submit")]);
  const submissions = period.periodKey ? await listVatReturnSubmissions(companyId, period.periodKey) : [];
  const accepted = submissions.find((s) => s.outcome === "accepted") ?? null;

  const title = (
    <>
      VAT return: <DisplayDate value={period.periodStart} /> to <DisplayDate value={period.periodEnd} />
    </>
  );
  const result = await getVatReturnForFiling(companyId, period);
  if (!result.ok) {
    return (
      <div>
        <PageHeader title={title} backHref="/vat-returns" backLabel="VAT returns" />
        <Callout tone="warning" className="mt-6">
          {result.reason === "not_vat_registered"
            ? "This company isn't VAT registered."
            : "Alfa works out VAT returns for standard accounting only, so file this return elsewhere for now."}
        </Callout>
      </div>
    );
  }

  const rows = boxRows(result.boxes);
  const toReview = itemsNeedingReview(result.contributions);
  const blockers = vatReturnBlockers(result);
  const prepared = period.status === "filed" ? null : await getVatReturnPreparation(companyId, period);
  const selfAccounted = result.contributions.filter((c) => c.selfAccountedVatPence !== 0);
  const filedFigures =
    period.status === "filed" && period.periodKey ? await getFiledFigures(companyId, period.periodKey) : null;
  const earlierErrors =
    period.status !== "filed" && period.source === "hmrc"
      ? (await listFiledPeriodErrors(companyId, period)).errors
      : [];
  const prepareBlocked =
    period.status === "in_progress"
      ? "The period hasn't ended yet, so the return can't be prepared."
      : (blockers[0] ?? null);

  return (
    <div>
      <PageHeader
        title={title}
        description={
          <>
            Due <DisplayDate value={period.dueDate} />. {PERIOD_STATUS_LABEL[period.status]}.
            {period.source === "hmrc" ? " Period from HMRC." : " Quarter worked out in Alfa."}
          </>
        }
        backHref="/vat-returns"
        backLabel="VAT returns"
      />

      <div className="mt-6 space-y-4">
        {accepted ? (
          <Callout tone="success">
            Submitted from Alfa. HMRC&apos;s receipt reference is {accepted.receiptId}.{" "}
            <Link href={`/vat-returns/${period.slug}/receipt`} className="underline">
              See the receipt
            </Link>
            .
          </Callout>
        ) : period.status === "filed" ? (
          <Callout tone="success">
            {period.source === "hmrc" ? "HMRC received this return" : "Marked as filed"}
            {period.filedOn ? (
              <>
                {" "}
                on <DisplayDate value={period.filedOn} />
              </>
            ) : null}
            . The figures below are what Alfa works out today, which may differ from what was filed.
          </Callout>
        ) : null}
        {period.status === "in_progress" ? (
          <Callout>This period hasn&apos;t ended yet. The figures are the return so far.</Callout>
        ) : null}
        {period.source === "calculated" && period.status !== "filed" ? (
          <Callout>
            Connect to HMRC in Settings to submit this return from Alfa. Until then you can check the figures here
            and file them elsewhere.
          </Callout>
        ) : null}
        {toReview.length ? (
          <Callout tone="warning" title="Tax codes to check">
            <p>
              Alfa guessed the tax code on {toReview.length === 1 ? "this document" : "these documents"} when tax
              codes were added. Open each one, check the code and save it.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {toReview.map((c) => (
                <li key={`${c.kind}:${c.id}`}>
                  <Link href={contributionHref(c)} className="underline">
                    {KIND_LABEL[c.kind]} {c.reference}
                  </Link>{" "}
                  (<DisplayDate value={c.date} />, {taxCodeDisplay(c.taxCode)})
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {selfAccounted.length ? (
          <Callout>
            {selfAccounted.length === 1 ? "1 purchase uses" : `${selfAccounted.length} purchases use`} reverse charge
            or postponed import VAT. Alfa accounts for the VAT at 20% of the net value in both Box 1 and Box 4, so it
            doesn&apos;t change what you pay. For postponed import VAT, check the amount against HMRC&apos;s monthly
            statement.
          </Callout>
        ) : null}
      </div>

      {filedFigures ? (
        <section className="mt-8 max-w-3xl">
          <h2 className="font-display text-lg font-semibold">What was filed</h2>
          {filedFigures.filed ? (
            <div className="mt-3">
              <FiledComparison hmrc={filedFigures.hmrc ?? null} sent={filedFigures.sent} current={result.boxes} />
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">
              {filedFigures.hmrc === undefined
                ? "Alfa hasn't had HMRC's copy of this return yet. It asks for it on the next check with HMRC."
                : "HMRC has no copy of this return to give back, which happens for returns filed before Making Tax Digital. Alfa can't check it for errors."}
            </p>
          )}
        </section>
      ) : null}

      {period.status !== "filed" && (earlierErrors.length > 0 || result.corrections.length > 0) ? (
        <section className="mt-8 max-w-3xl">
          <CorrectionsPanel
            slug={period.slug}
            canPrepare={canPrepare}
            canInclude={period.status === "open"}
            errors={earlierErrors.map((e) => ({
              periodKey: e.periodKey,
              periodStart: e.periodStart,
              periodEnd: e.periodEnd,
              pence: e.errorPence,
            }))}
            included={result.corrections.map((c) => ({
              periodKey: c.sourcePeriodKey,
              periodStart: c.sourcePeriodStart,
              periodEnd: c.sourcePeriodEnd,
              pence: c.netErrorPence,
            }))}
            thresholdPence={errorThresholdPence(result.boxes.totalValueSalesExVAT)}
            vat652Url={VAT652_URL}
          />
        </section>
      ) : null}

      <section className="mt-8 max-w-3xl">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-lg font-semibold">The nine boxes</h2>
          <HowWorkedOut title="How the boxes are worked out">
            <p>
              Standard accounting: sales by invoice and credit note date, purchases by expense date. Each line&apos;s
              tax code decides its boxes. Boxes 6 to 9 are whole pounds, with the pence dropped.
            </p>
            <p>
              Box 6 includes zero rated, exempt and overseas sales. Box 7 leaves out purchases outside the scope of
              VAT, such as wages. Reverse charge purchases are taken as services bought from abroad, so they are in
              Box 6 as well as Box 7; for the domestic reverse charge on construction, leave them out of Box 6.
            </p>
          </HowWorkedOut>
        </div>
        <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-surface">
          {rows.map((row) => {
            const value = (
              <span className="text-right font-medium tabular-nums">
                {row.box === 5 && result.netVatPence < 0
                  ? `${formatBox(row.value, row.unit)} back`
                  : formatBox(row.value, row.unit)}
              </span>
            );
            const head = (
              <>
                <span className="w-14 shrink-0 text-sm text-muted">Box {row.box}</span>
                <span className="flex-1 text-sm">{row.label}</span>
                {value}
              </>
            );
            if (!row.drillable) {
              return (
                <li key={row.box} className="flex items-start gap-3 px-4 py-3">
                  {head}
                  {row.box === 5 ? (
                    <ExplainFigure
                      figure="vat.due"
                      period={period.slug}
                      label="VAT to pay"
                      className="-my-1.5 -mr-2"
                    />
                  ) : null}
                </li>
              );
            }
            const items = boxItems(result.contributions, row.box as VatBox);
            return (
              <li key={row.box}>
                <details className="group">
                  <summary className="flex cursor-pointer items-start gap-3 px-4 py-3">{head}</summary>
                  <div className="px-4 pb-4">
                    {items.length === 0 ? (
                      <p className="text-sm text-muted">Nothing in this box for the period.</p>
                    ) : (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-muted">
                            <th className="py-1 font-normal">Date</th>
                            <th className="py-1 font-normal">Document</th>
                            <th className="py-1 font-normal">Tax code</th>
                            <th className="py-1 text-right font-normal">{row.box <= 4 ? "VAT" : "Net"}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.map(({ contribution: c, amountPence, selfAccounted: own }) => (
                            <tr key={`${c.kind}:${c.id}:${c.taxCode}`} className="border-t border-border">
                              <td className="py-1 pr-2 whitespace-nowrap tabular-nums">
                                <DisplayDate value={c.date} />
                              </td>
                              <td className="py-1 pr-2">
                                <Link href={contributionHref(c)} className="underline">
                                  {KIND_LABEL[c.kind]} {c.reference}
                                </Link>
                                {own ? <span className="text-muted"> (VAT you account for)</span> : null}
                              </td>
                              <td className="py-1 pr-2">{taxCodeDisplay(c.taxCode)}</td>
                              <td className="py-1 text-right tabular-nums">{formatGBP(amountPence)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
        {result.correctionPence !== 0 ? (
          <p className="mt-2 text-sm text-muted">
            Box {result.correctionPence < 0 ? 4 : 1} includes {formatGBP(Math.abs(result.correctionPence))} correcting
            earlier returns. The documents listed are this period&apos;s own.
          </p>
        ) : null}
      </section>

      {period.status === "filed" ? null : (
        <section className="mt-8 max-w-3xl">
          <PreparePanel
            slug={period.slug}
            canPrepare={canPrepare}
            blocked={prepareBlocked}
            prepared={
              prepared
                ? { preparedBy: prepared.preparedBy, preparedAt: prepared.preparedAt.toISOString(), note: prepared.note }
                : null
            }
            changedBoxes={prepared ? changedBoxes(prepared.boxes, result.boxes) : []}
          />
          {canSubmit ? (
            <div className="mt-4">
              <SubmitPanel
                slug={period.slug}
                boxes={result.boxes}
                netVatText={
                  result.netVatPence < 0
                    ? `${formatGBP(-result.netVatPence)} back from HMRC`
                    : `${formatGBP(result.netVatPence)} to pay`
                }
                declaration={VAT_DECLARATION}
                environment={hmrcEnvironment()}
                blocked={
                  period.status === "in_progress"
                    ? "HMRC won't take the return until the period has ended."
                    : period.source !== "hmrc"
                      ? "Connect to HMRC in Settings and check your VAT periods to submit from Alfa."
                      : (blockers[0] ?? null)
                }
              />
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted">An admin submits the return to HMRC.</p>
          )}
        </section>
      )}

      {submissions.some((s) => s.outcome !== "accepted") ? (
        <section className="mt-8 max-w-3xl">
          <h2 className="font-display text-lg font-semibold">Earlier attempts</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {submissions
              .filter((s) => s.outcome !== "accepted")
              .map((s) => (
                <li key={s.id}>
                  <DisplayDate value={s.submittedAt} withTime />
                  {s.submittedBy ? ` by ${s.submittedBy}` : ""}:{" "}
                  {s.outcome === "already_filed"
                    ? "HMRC already had the return, so it wasn't sent again."
                    : s.httpStatus === null
                      ? "no answer from HMRC."
                      : `HMRC refused it${s.errorCode ? ` (${s.errorCode})` : ""}${s.errorMessage ? `: ${s.errorMessage}` : "."}`}
                  {s.correlationId ? <span className="text-muted"> Reference {s.correlationId}.</span> : null}
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
