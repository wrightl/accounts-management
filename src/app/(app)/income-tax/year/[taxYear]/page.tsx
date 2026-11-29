import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { todayIsoDate } from "@/lib/dates";
import { taxYearLabel, taxYearOf, taxYearStartYear, taxYearWords } from "@/lib/income-tax/mtd";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import {
  ANNUAL_FIELDS,
  FINAL_DECLARATION_TEXT,
  finalDeclarationBlockers,
  getAnnualSubmission,
  getFinalDeclarationReadiness,
  listFinalDeclarationAttempts,
  listLosses,
} from "@/lib/income-tax/year-end";
import { formatGBP } from "@/lib/money";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TR } from "@/components/ui/table";
import {
  AnnualFiguresForm,
  FinalCalculationButton,
  FinalDeclarationForm,
  LossForm,
} from "@/components/income-tax/year-end-forms";

export const metadata: Metadata = { title: "End of the tax year" };

function Step({ done, title, children }: { done: boolean; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded border border-border p-4">
      <h2 className="font-display text-lg font-semibold">
        <span className={done ? "text-success" : "text-muted"}>{done ? "✓" : "○"}</span> {title}
      </h2>
      {children}
    </section>
  );
}

export default async function TaxYearPage({ params }: { params: Promise<{ taxYear: string }> }) {
  const { companyId } = await guardTenantPage("filing:read");
  const { taxYear } = await params;
  if (!/^\d{4}-\d{2}$/.test(taxYear) || taxYearLabel(taxYearStartYear(taxYear)) !== taxYear) notFound();
  const settings = await getIncomeTaxSettings(companyId);
  if (settings.entityType !== "sole_trader") notFound();

  const today = todayIsoDate();
  const [readiness, annual, losses, attempts, canPrepare, canSubmit, canConnect] = await Promise.all([
    getFinalDeclarationReadiness(companyId, taxYear, today),
    getAnnualSubmission(companyId, taxYear),
    listLosses(companyId),
    listFinalDeclarationAttempts(companyId, taxYear),
    hasPermission("tax:prepare"),
    hasPermission("tax:submit"),
    hasPermission("tax:connect"),
  ]);
  const blockers = finalDeclarationBlockers(readiness);
  const calc = readiness.calculation;
  const values = Object.fromEntries(
    Object.entries(annual?.figures ?? {}).map(([k, p]) => [k, (p / 100).toFixed(2).replace(/\.00$/, "")]),
  );
  const lossYears = Array.from({ length: 6 }, (_, i) => taxYearLabel(taxYearStartYear(taxYearOf(today)) - 1 - i))
    .filter((y) => taxYearStartYear(y) >= 2018)
    .map((y) => ({ value: y, label: taxYearWords(y) }));

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title={`End of the ${taxYearWords(taxYear)} tax year`}
        description="Year-end adjustments, losses and the final declaration, which replaces the Self Assessment return."
        backHref="/income-tax"
        backLabel="Income Tax"
      />

      {readiness.filed ? (
        <Callout tone="success">HMRC has the final declaration for this tax year. The books are locked to its end.</Callout>
      ) : null}

      <Step
        done={readiness.quarterly.expected > 0 && readiness.quarterly.received === readiness.quarterly.expected}
        title="Quarterly updates"
      >
        <p className="text-sm">
          {readiness.quarterly.expected
            ? `HMRC has ${readiness.quarterly.received} of the ${readiness.quarterly.expected} updates it expects for this year.`
            : "Alfa doesn't have HMRC's periods for this year yet. Check with HMRC on the Income Tax page."}{" "}
          <Link href="/income-tax" className="underline">
            See the quarters
          </Link>
          .
        </p>
      </Step>

      <Step done={readiness.annual === "sent" || readiness.annual === "nothing_to_add"} title="Year-end adjustments and allowances">
        <p className="text-sm text-muted">
          Capital allowances for equipment and vehicles, and adjustments to the profit in your books. Alfa doesn&apos;t
          keep an asset register yet, so enter the allowances your accountant has worked out.
        </p>
        {annual?.sentAt ? (
          <p className="text-sm">
            Sent to HMRC <DisplayDate value={annual.sentAt} withTime />.
          </p>
        ) : null}
        <AnnualFiguresForm
          taxYear={taxYear}
          fields={ANNUAL_FIELDS}
          values={values}
          nothingToAdd={annual?.nothingToAdd ?? false}
          canEdit={canPrepare && !readiness.filed}
          canSend={canSubmit && !readiness.filed}
          needsSending={readiness.annual === "changed" || readiness.annual === "needs_clearing"}
        />
      </Step>

      <Step done={losses.some((l) => l.hmrcLossId)} title="Losses from earlier years (if any)">
        <p className="text-sm text-muted">
          If the business made a loss in an earlier year that hasn&apos;t been used, tell HMRC so it can be set against
          later profits. Leave this if there isn&apos;t one.
        </p>
        {losses.length ? (
          <ul className="text-sm">
            {losses.map((l) => (
              <li key={l.taxYearBroughtForwardFrom}>
                {formatGBP(l.lossPence)} from {taxYearWords(l.taxYearBroughtForwardFrom)},{" "}
                {l.hmrcLossId ? `HMRC reference ${l.hmrcLossId}` : "waiting for HMRC to confirm it. Try again to check."}
              </li>
            ))}
          </ul>
        ) : null}
        {canSubmit && !readiness.filed ? <LossForm taxYear={taxYear} years={lossYears} /> : null}
      </Step>

      <Step done={Boolean(calc?.summary && !calc.summary.errors.length)} title="HMRC's final calculation">
        {calc?.summary ? (
          <Table>
            <TBody>
              <TR>
                <TD className="text-sm">Taxable profit</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calc.summary.taxableProfitPence != null ? formatGBP(calc.summary.taxableProfitPence) : ""}
                </TD>
              </TR>
              <TR>
                <TD className="text-sm">Income Tax</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calc.summary.incomeTaxDuePence != null ? formatGBP(calc.summary.incomeTaxDuePence) : ""}
                </TD>
              </TR>
              <TR>
                <TD className="text-sm">Class 4 National Insurance</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calc.summary.class4Pence != null ? formatGBP(calc.summary.class4Pence) : ""}
                </TD>
              </TR>
              <TR>
                <TD className="text-sm font-semibold">Total for the year</TD>
                <TD className="text-right text-sm font-semibold tabular-nums">
                  {calc.summary.totalDuePence != null ? formatGBP(calc.summary.totalDuePence) : ""}
                </TD>
              </TR>
            </TBody>
          </Table>
        ) : (
          <p className="text-sm text-muted">
            {calc
              ? "HMRC is working out the final calculation. It appears here in a few seconds."
              : "Once everything above is with HMRC, ask HMRC for the final calculation. It covers all your income for the year, not just this business."}
          </p>
        )}
        {calc?.summary?.errors.length ? (
          <Callout tone="danger">
            <ul className="list-disc pl-5">
              {calc.summary.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {calc?.summary?.warnings.length ? (
          <Callout tone="warning">
            <ul className="list-disc pl-5">
              {calc.summary.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {canConnect && readiness.taxYearEnded && !readiness.filed ? (
          <FinalCalculationButton taxYear={taxYear} pendingCalculationId={calc && !calc.summary ? calc.calculationId : null} />
        ) : null}
      </Step>

      <Step done={readiness.filed} title="Final declaration">
        {readiness.filed ? (
          <p className="text-sm">Done.</p>
        ) : !canSubmit ? (
          <p className="text-sm text-muted">An admin makes the final declaration.</p>
        ) : blockers.length ? (
          <Callout tone="warning">
            <ul className="list-disc pl-5">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </Callout>
        ) : (
          <FinalDeclarationForm taxYear={taxYear} calculationId={calc!.calculationId} declaration={FINAL_DECLARATION_TEXT} />
        )}
        {attempts.length ? (
          <ul className="text-sm text-muted">
            {attempts.map((a) => (
              <li key={a.id}>
                <DisplayDate value={a.submittedAt} withTime />:{" "}
                {a.receiptId
                  ? `received by HMRC, reference ${a.receiptId}`
                  : a.httpStatus === null
                    ? "no answer from HMRC"
                    : "refused"}
              </li>
            ))}
          </ul>
        ) : null}
      </Step>
    </div>
  );
}
