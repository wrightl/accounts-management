import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { getStoredItsa } from "@/lib/hmrc/itsa";
import { listQuarterlySubmissions, quarterlyPeriodKey, quarterlyUpdateBlockers } from "@/lib/income-tax/submit";
import { HMRC_LINE_LABEL } from "@/lib/income-tax/categories";
import { taxYearWords } from "@/lib/income-tax/mtd";
import { getItsaPeriod } from "@/lib/income-tax/periods";
import { getItsaPeriodSummary } from "@/lib/income-tax/period-summary";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import { toHmrcCumulativeBody, type Contribution, type SummarySection } from "@/lib/income-tax/summary";
import { formatGBP } from "@/lib/money";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { SubmitUpdatePanel } from "@/components/income-tax/submit-update-panel";
import { RefundsToSort } from "@/components/bank/refunds-to-sort";
import { listRefundsToSort } from "@/lib/bank/refunds-to-sort";
import { UnexplainedBankLines } from "@/components/income-tax/unexplained-bank-lines";
import { getUnexplainedBankLines } from "@/lib/bank/unexplained";

export const metadata: Metadata = { title: "Quarterly update" };

/** Payments listed before the rest are left to Transactions. */
const UNEXPLAINED_SHOWN = 20;

const STATUS_LABEL = { filed: "Sent to HMRC", open: "To send", in_progress: "Quarter not ended" } as const;

function sectionLabel(section: SummarySection): string {
  if (section === "turnover") return "Turnover";
  if (section === "other") return "Other business income";
  return HMRC_LINE_LABEL[section];
}

function hrefFor(c: Contribution): string | null {
  if (c.kind === "invoice") return `/invoices/${c.id}`;
  if (c.kind === "credit_note") return `/credit-notes/${c.id}`;
  if (c.kind === "expense") return `/expenses/${c.id}`;
  if (c.kind === "refund" && c.date) return `/transactions?from=${c.date}&to=${c.date}`;
  return null;
}

function Drilldown({ rows }: { rows: Contribution[] }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Date</TH>
          <TH>Record</TH>
          <TH className="text-right">Amount</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((c) => {
          const href = hrefFor(c);
          return (
            <TR key={`${c.kind}:${c.id}`}>
              <TD className="whitespace-nowrap text-sm">
                <DisplayDate value={c.date} />
              </TD>
              <TD className="text-sm">
                {href ? (
                  <Link href={href} className="underline">
                    {c.ref || c.label}
                  </Link>
                ) : (
                  c.ref || c.label
                )}
                {c.ref ? <span className="text-muted"> {c.label}</span> : null}
                {c.category ? <span className="block text-xs text-muted">{c.category}</span> : null}
                {c.disallowable ? (
                  <span className="block text-xs text-warning">{c.reason ?? "Disallowable"}</span>
                ) : null}
              </TD>
              <TD className="text-right text-sm tabular-nums">{formatGBP(c.pence)}</TD>
            </TR>
          );
        })}
      </TBody>
    </Table>
  );
}

export default async function ItsaPeriodPage({ params }: { params: Promise<{ period: string }> }) {
  const { companyId } = await guardTenantPage("filing:read");
  const { period: slug } = await params;
  const settings = await getIncomeTaxSettings(companyId);
  if (settings.entityType !== "sole_trader") notFound();
  const period = await getItsaPeriod(companyId, slug);
  if (!period) notFound();

  const title = (
    <>
      <DisplayDate value={period.periodStart} /> to <DisplayDate value={period.periodEnd} />
    </>
  );
  const result = await getItsaPeriodSummary(companyId, period);
  if (!result.ok) {
    return (
      <div>
        <PageHeader title={title} backHref="/income-tax" backLabel="Income Tax" />
        <Callout tone="warning" className="mt-6">
          Choose cash basis or traditional accounting in{" "}
          <Link href="/settings/business" className="underline">
            Settings
          </Link>{" "}
          first. It decides when income and costs count, so Alfa can&apos;t work out the update without it.
        </Callout>
      </div>
    );
  }
  const { summary, basis, savingsInterestPence } = result;
  const blockers = quarterlyUpdateBlockers(summary).filter((b) => !b.startsWith("Confirm where"));
  const range = { from: period.periodStart, to: period.periodEnd };
  const [canSubmit, stored, canWrite, refundsToSort, unexplained] = await Promise.all([
    hasPermission("tax:submit"),
    getStoredItsa(companyId),
    hasPermission("accounts:write"),
    listRefundsToSort(companyId, range),
    getUnexplainedBankLines(companyId, range, UNEXPLAINED_SHOWN),
  ]);
  const linkedBusiness = stored?.businesses.find((b) => b.linked) ?? null;
  const linked = linkedBusiness !== null;
  // Only this business's attempts for this period, not another self-employment's.
  const history = linkedBusiness
    ? await listQuarterlySubmissions(companyId, quarterlyPeriodKey(linkedBusiness.businessId, period.periodEnd))
    : [];
  const sendBlocked =
    period.source !== "hmrc" || !linked
      ? "Connect to HMRC on the Income Tax page, so Alfa has HMRC's periods for your business, before sending."
      : period.status === "in_progress"
        ? "You can send this update once the quarter has ended."
        : quarterlyUpdateBlockers(summary)[0] ?? null;
  const bySection = Map.groupBy(summary.contributions, (c) => c.section);
  const incomeRows: Array<{ section: SummarySection; pence: number }> = [
    { section: "turnover", pence: summary.turnoverPence },
    { section: "other", pence: summary.otherIncomePence },
  ];
  const expenseLines = summary.lines.filter((l) => l.expensePence !== 0 || l.disallowablePence !== 0);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={title}
        description={`Quarterly update for the ${taxYearWords(period.taxYear)} tax year so far. ${STATUS_LABEL[period.status]}.`}
        backHref="/income-tax"
        backLabel="Income Tax"
      />
      <p className="mt-2 text-sm text-muted">
        Due <DisplayDate value={period.dueDate} />.{" "}
        {basis === "cash"
          ? "On the cash basis: income when it was received and costs when they were paid."
          : "On traditional accounting: income when invoiced and costs when incurred."}{" "}
        Each update covers the tax year from its start, so it replaces the last one.
      </p>

      {blockers.map((b) => (
        <Callout key={b} tone="danger" className="mt-6">
          {b}
        </Callout>
      ))}
      {summary.checks.length ? (
        <Callout tone="warning" className="mt-6">
          <p>Check where these categories go before sending:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {summary.checks.map((c) => (
              <li key={c.category}>
                <strong>{c.category}</strong> ({formatGBP(c.pence)}), now under {HMRC_LINE_LABEL[c.line].toLowerCase()}.{" "}
                {c.message}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            <Link href="/income-tax/categories" className="underline">
              Check the HMRC lines
            </Link>
          </p>
        </Callout>
      ) : null}

      <UnexplainedBankLines
        className="mt-6"
        lines={unexplained}
        range={range}
        returnTo={`/income-tax/${period.slug}`}
        canWrite={canWrite}
      />

      <RefundsToSort
        className="mt-6"
        rows={refundsToSort}
        canWrite={canWrite}
        intro="You can still send this update, but check these first."
        showAllHref="/transactions?reconciliation=refund_to_sort"
      />

      <section className="mt-8 space-y-2">
        <h2 className="font-display text-lg font-semibold">Income</h2>
        <Table>
          <TBody>
            {incomeRows.map((r) => (
              <TR key={r.section}>
                <TD className="text-sm">{sectionLabel(r.section)}</TD>
                <TD className="text-right text-sm tabular-nums">{formatGBP(r.pence)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {savingsInterestPence > 0 ? (
          <p className="text-sm text-muted">
            Bank interest {formatGBP(savingsInterestPence)} isn&apos;t business income. Report it on your tax return as
            savings income.
          </p>
        ) : null}
      </section>

      <section className="mt-8 space-y-2">
        <h2 className="font-display text-lg font-semibold">Expenses</h2>
        {expenseLines.length === 0 ? (
          <p className="text-sm text-muted">No expenses count in this period yet.</p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>HMRC line</TH>
                <TH className="text-right">Expenses</TH>
                <TH className="text-right">Of which disallowable</TH>
              </TR>
            </THead>
            <TBody>
              {expenseLines.map((l) => (
                <TR key={l.line}>
                  <TD className="text-sm">{l.label}</TD>
                  <TD className="text-right text-sm tabular-nums">{formatGBP(l.expensePence)}</TD>
                  <TD className="text-right text-sm tabular-nums">
                    {l.disallowablePence ? formatGBP(l.disallowablePence) : ""}
                  </TD>
                </TR>
              ))}
              <TR>
                <TD className="text-sm font-semibold">Total</TD>
                <TD className="text-right text-sm font-semibold tabular-nums">{formatGBP(summary.totalExpensesPence)}</TD>
                <TD className="text-right text-sm font-semibold tabular-nums">
                  {summary.totalDisallowablePence ? formatGBP(summary.totalDisallowablePence) : ""}
                </TD>
              </TR>
            </TBody>
          </Table>
        )}
        <p className="text-sm">
          Taxable profit so far: <strong>{formatGBP(summary.profitPence)}</strong>
          <span className="text-muted">
            {" "}
            (before capital allowances and any adjustments, which come at the year end)
          </span>
        </p>
      </section>

      <section className="mt-10 space-y-4">
        <h2 className="font-display text-lg font-semibold">Where each figure comes from</h2>
        {[...incomeRows.map((r) => r.section), ...expenseLines.map((l) => l.line)].map((section) => {
          const rows = bySection.get(section) ?? [];
          if (!rows.length) return null;
          return (
            <details key={section} className="rounded border border-border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                {sectionLabel(section)}: {rows.length} record{rows.length === 1 ? "" : "s"}
              </summary>
              <div className="mt-3">
                <Drilldown rows={rows} />
              </div>
            </details>
          );
        })}
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="font-display text-lg font-semibold">Send to HMRC</h2>
        {period.status === "filed" ? (
          <Callout tone="success">
            HMRC has this update{period.receivedOn ? <> (received <DisplayDate value={period.receivedOn} />)</> : null}.
            Any change from here goes into the next quarter&apos;s update.
          </Callout>
        ) : !canSubmit ? (
          <p className="text-sm text-muted">An admin sends quarterly updates to HMRC.</p>
        ) : sendBlocked ? (
          <Callout tone="warning">{sendBlocked}</Callout>
        ) : (
          <SubmitUpdatePanel slug={period.slug} body={toHmrcCumulativeBody(summary, period)} />
        )}
        {history.length ? (
          <Table>
            <THead>
              <TR>
                <TH>Sent</TH>
                <TH>By</TH>
                <TH>Outcome</TH>
              </TR>
            </THead>
            <TBody>
              {history.map((h) => (
                <TR key={h.id}>
                  <TD className="text-sm">
                    <DisplayDate value={h.submittedAt} withTime />
                  </TD>
                  <TD className="text-sm">{h.submittedByName ?? ""}</TD>
                  <TD className="text-sm">
                    {h.receiptId
                      ? `Received by HMRC, reference ${h.receiptId}`
                      : h.confirmedByRetrieval
                        ? "HMRC already had it from an earlier attempt"
                        : h.httpStatus === null
                          ? "No answer from HMRC"
                          : `Refused${h.code ? ` (${h.code})` : ""}`}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : null}
      </section>

      {summary.uncategorisedCount ? (
        <p className="mt-6 text-sm text-muted">
          {summary.uncategorisedCount} expense{summary.uncategorisedCount === 1 ? " has" : "s have"} no category.
        </p>
      ) : null}
    </div>
  );
}
