import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { hmrcConnectEnabled, hmrcItsaEnabled, missingHmrcScopes } from "@/lib/hmrc/config";
import { getHmrcConnectionStatus } from "@/lib/hmrc/connections";
import { getStoredItsa, MTD_ITSA_SIGN_UP_URL, type StoredItsaObligation } from "@/lib/hmrc/itsa";
import { todayIsoDate } from "@/lib/dates";
import {
  checkMtdForIncomeTax,
  maskNino,
  mtdTestYears,
  mtdThreshold,
  taxYearOf,
  taxYearWords,
} from "@/lib/income-tax/mtd";
import { listItsaPeriods } from "@/lib/income-tax/periods";
import { getLatestCalculation } from "@/lib/income-tax/calculations";
import { estimateIncomeTax } from "@/lib/income-tax/estimate";
import { getItsaPeriodSummary } from "@/lib/income-tax/period-summary";
import { CalculationActions } from "@/components/income-tax/calculation-panel";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import { formatGBP } from "@/lib/money";
import { formatIsoDateLong } from "@/lib/dates";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ItsaBusinessChooser, ItsaSyncButton } from "@/components/income-tax/itsa-hmrc-panel";
import { MtdCheckForm } from "@/components/income-tax/mtd-check-form";
import { NinoForm } from "@/components/income-tax/nino-form";

export const metadata: Metadata = { title: "Income Tax" };

const BUSINESS_TYPE: Record<string, string> = {
  "self-employment": "Self-employment",
  "uk-property": "UK property",
  "foreign-property": "Foreign property",
  "property-unspecified": "Property",
};

function ObligationRows({ rows, today }: { rows: StoredItsaObligation[]; today: string }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Period</TH>
          <TH>Due</TH>
          <TH>Status</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((o) => (
          <TR key={`${o.kind}:${o.periodStart}:${o.periodEnd}`}>
            <TD className="text-sm">
              <DisplayDate value={o.periodStart} /> to <DisplayDate value={o.periodEnd} />
            </TD>
            <TD className="text-sm">
              <DisplayDate value={o.dueDate} />
            </TD>
            <TD className="text-sm">
              {o.status === "fulfilled" ? (
                <>
                  Received{o.receivedOn ? <> <DisplayDate value={o.receivedOn} /></> : null}
                </>
              ) : o.dueDate < today ? (
                <span className="font-semibold text-destructive">Overdue</span>
              ) : (
                "To send"
              )}
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

export default async function IncomeTaxPage() {
  const { companyId } = await guardTenantPage("filing:read");
  const settings = await getIncomeTaxSettings(companyId);

  if (settings.entityType !== "sole_trader") {
    return (
      <div>
        <PageHeader title="Income Tax" description="Making Tax Digital for Income Tax." />
        <Callout className="mt-6">
          Making Tax Digital for Income Tax is for sole traders and landlords. A limited company pays corporation tax
          instead.
        </Callout>
      </div>
    );
  }

  const today = todayIsoDate();
  const [canConnect, canPrepare] = await Promise.all([hasPermission("tax:connect"), hasPermission("tax:prepare")]);
  const connectEnabled = hmrcConnectEnabled();
  const itsaEnabled = hmrcItsaEnabled();
  const [status, stored, periods] = await Promise.all([
    connectEnabled ? getHmrcConnectionStatus(companyId) : null,
    getStoredItsa(companyId),
    listItsaPeriods(companyId, today),
  ]);
  const missing = status?.connected ? missingHmrcScopes("sole_trader", status.scopes) : [];
  const calculation = stored ? await getLatestCalculation(companyId) : null;
  const calcYear = calculation?.taxYear ?? taxYearOf(today);
  // Alfa's own estimate on the profit so far, from the latest quarter of that tax year.
  const estimatePeriod =
    periods.periods.find((p) => p.taxYear === calcYear && p.status !== "in_progress") ??
    periods.periods.find((p) => p.taxYear === calcYear) ??
    null;
  const estimateSummary = estimatePeriod ? await getItsaPeriodSummary(companyId, estimatePeriod) : null;
  const estimate =
    estimateSummary?.ok && estimatePeriod ? estimateIncomeTax(estimateSummary.summary.profitPence, calcYear) : null;
  const check = checkMtdForIncomeTax(settings.itsaQualifyingIncome);
  const currentYear = taxYearOf(today);
  const years = mtdTestYears(today).map((taxYear) => {
    const rule = mtdThreshold(taxYear)!;
    return {
      taxYear,
      words: taxYearWords(taxYear),
      threshold: formatGBP(rule.thresholdPence),
      startsOn: formatIsoDateLong(rule.startsOn),
      current: taxYear === currentYear,
    };
  });
  const values = Object.fromEntries(
    Object.entries(settings.itsaQualifyingIncome ?? {}).map(([y, p]) => [y, (p / 100).toFixed(2).replace(/\.00$/, "")]),
  );
  const selfEmployments = stored?.businesses.filter((b) => b.typeOfBusiness === "self-employment") ?? [];
  const otherSources = stored?.businesses.filter((b) => b.typeOfBusiness !== "self-employment") ?? [];
  const finals = stored?.obligations.filter((o) => o.kind === "final_declaration") ?? [];
  const needsChoice = selfEmployments.length > 1 && !selfEmployments.some((b) => b.linked);

  return (
    <div>
      <PageHeader
        title="Income Tax"
        description="Making Tax Digital for Income Tax: quarterly updates and the final declaration."
      />

      <section className="mt-8 max-w-3xl space-y-3">
        <h2 className="font-display text-lg font-semibold">Do you need to use Making Tax Digital?</h2>
        {check.status === "required" ? (
          <Callout tone={check.startsOn <= today ? "warning" : "info"}>
            Going by your {taxYearWords(check.testYear)} income of {formatGBP(check.incomePence)}, which is over{" "}
            {formatGBP(check.thresholdPence)}, Making Tax Digital for Income Tax applies to you from{" "}
            <DisplayDate value={check.startsOn} />. You&apos;ll send HMRC an update every quarter and a final
            declaration after each tax year, instead of a Self Assessment return.
          </Callout>
        ) : check.status === "not_yet" ? (
          <Callout>
            Your income is under the threshold for the years you gave, so Making Tax Digital doesn&apos;t apply to you
            yet. Check again each year: the threshold drops to £20,000 from April 2028.
          </Callout>
        ) : null}
        <p className="text-sm text-muted">
          Add up your income from self-employment and property in each tax year, before taking off expenses. HMRC
          decides from the tax return it has for that year, and some people are exempt, so this is a guide.{" "}
          <a
            href="https://www.gov.uk/guidance/check-if-youre-eligible-for-making-tax-digital-for-income-tax"
            className="underline"
            target="_blank"
            rel="noreferrer"
          >
            HMRC&apos;s guidance
          </a>
          .
        </p>
        <Card>
          <MtdCheckForm years={years} values={values} canEdit={canPrepare} />
        </Card>
      </section>

      <section className="mt-10 max-w-3xl space-y-3">
        <h2 className="font-display text-lg font-semibold">HMRC</h2>
        {!connectEnabled || !itsaEnabled ? (
          <Callout>
            Sending Income Tax updates from Alfa isn&apos;t switched on yet. Deadlines shows your quarterly dates from the
            check above in the meantime.
          </Callout>
        ) : (
          <Card className="space-y-4">
            <NinoForm masked={settings.nino ? maskNino(settings.nino) : null} canEdit={canConnect} />
            {!status?.connected ? (
              <p className="text-sm">
                {canConnect ? (
                  <>
                    <Link href="/settings/hmrc" className="underline">
                      Connect to HMRC
                    </Link>{" "}
                    so Alfa can see your Income Tax record.
                  </>
                ) : (
                  "An admin needs to connect this business to HMRC."
                )}
              </p>
            ) : missing.length ? (
              <Callout tone="warning">
                This business connected to HMRC before Alfa could do Income Tax.{" "}
                {canConnect ? (
                  <>
                    <Link href="/settings/hmrc" className="underline">
                      Connect again
                    </Link>{" "}
                    and agree to let Alfa see your Income Tax.
                  </>
                ) : (
                  "An admin needs to connect again in Settings."
                )}
              </Callout>
            ) : !settings.nino ? null : (
              <>
                <p className="text-sm text-muted">
                  {stored ? (
                    <>
                      Last checked with HMRC <DisplayDate value={stored.syncedAt} withTime />. Alfa checks every day,
                      and Deadlines uses HMRC&apos;s dates.
                    </>
                  ) : (
                    "Alfa hasn't checked your Income Tax with HMRC yet. It checks every day, or you can check now."
                  )}
                </p>
                {canConnect ? <ItsaSyncButton /> : null}
              </>
            )}
          </Card>
        )}
      </section>

      <section className="mt-10 max-w-3xl space-y-3">
        <h2 className="font-display text-lg font-semibold">Quarterly updates</h2>
        <p className="text-sm text-muted">
          {periods.source === "hmrc"
            ? "The periods HMRC expects from you. "
            : periods.mtdFrom
              ? "The standard quarters from when Making Tax Digital applies to you. Once Alfa is connected to HMRC it uses HMRC's own periods. "
              : "This tax year's quarters, as a preview until you know when Making Tax Digital applies to you. "}
          Each update covers the tax year from its start. Open one to see the figures Alfa would send and where each
          comes from.{" "}
          <Link href="/income-tax/categories" className="underline">
            Choose the HMRC line for each expense category
          </Link>
          .
        </p>
        <Table>
          <THead>
            <TR>
              <TH>Period</TH>
              <TH>Due</TH>
              <TH>Status</TH>
            </TR>
          </THead>
          <TBody>
            {periods.periods.map((p) => (
              <TR key={p.slug}>
                <TD className="text-sm">
                  <Link href={`/income-tax/${p.slug}`} className="underline">
                    <DisplayDate value={p.periodStart} /> to <DisplayDate value={p.periodEnd} />
                  </Link>
                </TD>
                <TD className="text-sm">
                  <DisplayDate value={p.dueDate} />
                </TD>
                <TD className="text-sm">
                  {p.status === "filed" ? (
                    <>Received{p.receivedOn ? <> <DisplayDate value={p.receivedOn} /></> : null}</>
                  ) : p.status === "in_progress" ? (
                    "Quarter not ended"
                  ) : p.dueDate < today ? (
                    <span className="font-semibold text-destructive">Overdue</span>
                  ) : (
                    "To send"
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </section>

      {stored ? (
        <section className="mt-10 max-w-3xl space-y-3">
          <h2 className="font-display text-lg font-semibold">Tax so far</h2>
          <p className="text-sm text-muted">
            HMRC works out your tax for the {taxYearWords(calcYear)} tax year each time it gets an update. Alfa shows
            its own rough figure beside it: Income Tax and Class 4 National Insurance on the business profit alone, at
            the rates for England, Wales and Northern Ireland.
          </p>
          <Table>
            <THead>
              <TR>
                <TH></TH>
                <TH className="text-right">HMRC</TH>
                <TH className="text-right">Alfa&apos;s estimate</TH>
              </TR>
            </THead>
            <TBody>
              <TR>
                <TD className="text-sm">Taxable profit</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calculation?.summary?.taxableProfitPence != null ? formatGBP(calculation.summary.taxableProfitPence) : ""}
                </TD>
                <TD className="text-right text-sm tabular-nums">{estimate ? formatGBP(estimate.profitPence) : ""}</TD>
              </TR>
              <TR>
                <TD className="text-sm">Income Tax</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calculation?.summary?.incomeTaxDuePence != null ? formatGBP(calculation.summary.incomeTaxDuePence) : ""}
                </TD>
                <TD className="text-right text-sm tabular-nums">{estimate ? formatGBP(estimate.incomeTaxPence) : ""}</TD>
              </TR>
              <TR>
                <TD className="text-sm">Class 4 National Insurance</TD>
                <TD className="text-right text-sm tabular-nums">
                  {calculation?.summary?.class4Pence != null ? formatGBP(calculation.summary.class4Pence) : ""}
                </TD>
                <TD className="text-right text-sm tabular-nums">{estimate ? formatGBP(estimate.class4Pence) : ""}</TD>
              </TR>
              <TR>
                <TD className="text-sm font-semibold">Total due so far</TD>
                <TD className="text-right text-sm font-semibold tabular-nums">
                  {calculation?.summary?.totalDuePence != null ? formatGBP(calculation.summary.totalDuePence) : ""}
                </TD>
                <TD className="text-right text-sm font-semibold tabular-nums">{estimate ? formatGBP(estimate.totalPence) : ""}</TD>
              </TR>
            </TBody>
          </Table>
          {calculation?.summary?.endOfYear?.taxAndNicsPence != null ? (
            <p className="text-sm">
              HMRC&apos;s projection for the whole year: <strong>{formatGBP(calculation.summary.endOfYear.taxAndNicsPence)}</strong>.
            </p>
          ) : null}
          <p className="text-sm text-muted">
            {calculation
              ? calculation.summary
                ? <>HMRC calculated this <DisplayDate value={calculation.retrievedAt} withTime />.</>
                : "HMRC is working out the latest calculation. It appears here in a few seconds."
              : "HMRC hasn't been asked for a calculation yet. Alfa asks after each quarterly update."}
            {estimatePeriod ? (
              <>
                {" "}
                Alfa&apos;s estimate is on the profit to <DisplayDate value={estimatePeriod.periodEnd} />.
              </>
            ) : null}
          </p>
          {calculation?.summary?.errors.length ? (
            <Callout tone="danger">
              <p>HMRC found problems with the figures:</p>
              <ul className="mt-1 list-disc pl-5">
                {calculation.summary.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {calculation?.summary?.warnings.length ? (
            <Callout tone="warning">
              <ul className="list-disc pl-5">
                {calculation.summary.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {canConnect && !missing.length ? (
            <CalculationActions
              taxYear={calcYear}
              pendingCalculationId={calculation && !calculation.summary ? calculation.calculationId : null}
            />
          ) : null}
        </section>
      ) : null}

      {stored ? (
        <section className="mt-10 max-w-3xl space-y-6">
          <div className="space-y-2">
            <h2 className="font-display text-lg font-semibold">Your businesses with HMRC</h2>
            {stored.businesses.length === 0 ? (
              <Callout>
                HMRC has no businesses for you under Making Tax Digital. If it applies to you,{" "}
                <a href={MTD_ITSA_SIGN_UP_URL} className="underline" target="_blank" rel="noreferrer">
                  sign up with HMRC
                </a>
                , then check again.
              </Callout>
            ) : (
              <>
                {needsChoice ? (
                  <Callout tone="warning">
                    HMRC lists more than one self-employment for you. Choose the one these books are for.
                  </Callout>
                ) : null}
                <ItsaBusinessChooser
                  canEdit={canConnect}
                  businesses={selfEmployments.map((b) => ({
                    businessId: b.businessId,
                    name: [b.tradingName, b.tradingType].filter(Boolean).join(", ") || b.businessId,
                    linked: b.linked,
                  }))}
                />
                {otherSources.length ? (
                  <p className="text-sm text-muted">
                    Also with HMRC:{" "}
                    {otherSources.map((b) => BUSINESS_TYPE[b.typeOfBusiness] ?? b.typeOfBusiness).join(", ")}. Alfa
                    doesn&apos;t keep books for property income, so send those updates another way.
                  </p>
                ) : null}
              </>
            )}
          </div>

          {finals.length ? (
            <div className="space-y-2">
              <h2 className="font-display text-lg font-semibold">Final declarations</h2>
              <ObligationRows rows={finals} today={today} />
              <ul className="text-sm">
                {[...new Set(finals.map((f) => taxYearOf(f.periodEnd)))].map((y) => (
                  <li key={y}>
                    <Link href={`/income-tax/year/${y}`} className="underline">
                      End of the {taxYearWords(y)} tax year
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
