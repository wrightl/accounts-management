import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { getCompanySettings } from "@/lib/settings/queries";
import { listPreparedPeriodSlugs, listVatReturnPeriods } from "@/lib/vat-return/periods";
import { getVatReturnForFiling, listFiledPeriodErrors } from "@/lib/vat-return/filing";
import { getStoredVatAccount } from "@/lib/hmrc/vat-account";
import { todayIsoDate } from "@/lib/dates";
import { formatGBP } from "@/lib/money";
import { cn } from "@/lib/utils";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { ExplainFigure } from "@/components/ui/explain-figure";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PERIOD_STATUS_LABEL, PERIOD_STATUS_STYLE } from "@/components/vat-returns/format";
import { HmrcVatAccount } from "@/components/vat-returns/hmrc-account";

export const metadata: Metadata = { title: "VAT returns" };

export default async function VatReturnsPage() {
  const { companyId } = await guardTenantPage("filing:read");
  const company = await getCompanySettings(companyId);

  if (!company.vatRegistered) {
    return (
      <div>
        <PageHeader title="VAT returns" description="Check and file your VAT returns." />
        <Callout className="mt-6">
          This company isn&apos;t VAT registered. Turn on VAT registration in Settings to see VAT returns here.
        </Callout>
      </div>
    );
  }

  const [{ periods, source }, preparedSlugs, account, filedErrors] = await Promise.all([
    listVatReturnPeriods(companyId),
    listPreparedPeriodSlugs(companyId),
    getStoredVatAccount(companyId),
    listFiledPeriodErrors(companyId),
  ]);
  const nextToFile = periods.filter((p) => p.status === "open").at(-1) ?? null;

  // The amount due is worked out for returns still to file; filed ones are HMRC's record.
  const netVat = new Map<string, number>();
  if (company.vatAccountingScheme === "standard") {
    const open = periods.filter((p) => p.status !== "filed");
    const results = await Promise.all(open.map((p) => getVatReturnForFiling(companyId, p)));
    results.forEach((r, i) => {
      if (r.ok) netVat.set(open[i]!.slug, r.netVatPence);
    });
  }

  return (
    <div>
      <PageHeader title="VAT returns" description="Check each VAT return before it goes to HMRC." />

      {company.vatAccountingScheme !== "standard" ? (
        <Callout tone="warning" className="mt-6">
          Alfa works out VAT returns for standard accounting only. Your company is set to{" "}
          {company.vatAccountingScheme === "cash" ? "cash accounting" : "the Flat Rate Scheme"}, so file your
          returns elsewhere for now.
        </Callout>
      ) : null}
      {source === "calculated" ? (
        <Callout className="mt-6">
          These quarters are worked out from your VAT quarter dates in Deadlines. Connect to HMRC in Settings to
          use HMRC&apos;s own periods, which you&apos;ll need to submit a return from Alfa.
        </Callout>
      ) : null}

      {filedErrors.errors.length ? (
        <Callout tone="warning" className="mt-6">
          The books now give different VAT for{" "}
          {filedErrors.errors.length === 1 ? "1 return already filed" : `${filedErrors.errors.length} returns already filed`}
          .{" "}
          {nextToFile ? (
            <>
              Open the{" "}
              <Link href={`/vat-returns/${nextToFile.slug}`} className="underline">
                next return to file
              </Link>{" "}
              to see the difference and correct it.
            </>
          ) : (
            "Once the next period ends, you can correct it on that return."
          )}
        </Callout>
      ) : null}

      {periods.length === 0 ? (
        <p className="mt-6 text-sm text-muted">HMRC has no VAT periods for this company yet.</p>
      ) : (
        <div className="mt-6">
          <Table>
            <THead>
              <TR>
                <TH>Period</TH>
                <TH>Due</TH>
                <TH>Status</TH>
                <TH className="text-right">VAT to pay</TH>
              </TR>
            </THead>
            <TBody>
              {periods.map((p) => {
                const net = netVat.get(p.slug);
                return (
                  <TR key={p.slug}>
                    <TD>
                      <Link href={`/vat-returns/${p.slug}`} className="font-medium underline">
                        <DisplayDate value={p.periodStart} /> to <DisplayDate value={p.periodEnd} />
                      </Link>
                      {preparedSlugs.has(p.slug) && p.status !== "filed" ? (
                        <p className="text-xs text-muted">Prepared</p>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap tabular-nums">
                      <DisplayDate value={p.dueDate} />
                    </TD>
                    <TD>
                      <span
                        className={cn(
                          "inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium",
                          PERIOD_STATUS_STYLE[p.status],
                        )}
                      >
                        {PERIOD_STATUS_LABEL[p.status]}
                      </span>
                    </TD>
                    <TD className="text-right tabular-nums">
                      {net === undefined ? (
                        ""
                      ) : (
                        <span className="inline-flex items-center justify-end gap-1">
                          {net < 0 ? `${formatGBP(-net)} back` : formatGBP(net)}
                          <ExplainFigure
                            figure="vat.due"
                            period={p.slug}
                            label="VAT to pay"
                            className="-my-1.5 -mr-2"
                          />
                        </span>
                      )}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
      )}

      {account ? <HmrcVatAccount account={account} today={todayIsoDate()} /> : null}
    </div>
  );
}
