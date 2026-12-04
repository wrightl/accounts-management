import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { SafeToPayAssumptionsForm } from "@/components/safe-to-pay/assumptions-form";
import { buttonClasses } from "@/components/ui/button";
import { formatGBP } from "@/lib/money";
import { getSafeToPay } from "@/lib/safe-to-pay/queries";
import { DisplayDate } from "@/components/date-format-provider";
import { Term } from "@/components/ui/term";
import { ExplainFigure } from "@/components/ui/explain-figure";
import { getDateFormat } from "@/lib/date-format.server";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";
import { Card, cardClasses } from "@/components/ui/card";

export const metadata: Metadata = { title: "Safe to pay yourself" };

function Row({
  label,
  pence,
  sign,
  strong,
  children,
}: {
  label: React.ReactNode;
  pence: number;
  sign?: "−" | "+";
  strong?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <>
      <dt className={strong ? "font-medium" : "text-muted"}>
        {label}
        {children}
      </dt>
      <dd className={`text-right tabular-nums ${strong ? "font-medium" : ""}`}>
        {sign && pence ? sign : ""}
        {formatGBP(pence)}
      </dd>
    </>
  );
}

function Parts({ parts }: { parts: Array<{ label: string; pence: number }> }) {
  const shown = parts.filter((p) => p.pence !== 0);
  if (shown.length < 2) return null;
  return (
    <ul className="text-xs">
      {shown.map((p) => (
        <li key={p.label}>
          {p.label}: {formatGBP(p.pence)}
        </li>
      ))}
    </ul>
  );
}

export default async function SafeToPayPage() {
  const { companyId, entityType } = await guardTenantPage("reports:read");
  if (entityType !== "limited_company") redirect("/reports");
  const [canManage, canDeclare] = await Promise.all([
    hasPermission("settings:manage"),
    hasPermission("accounts:write"),
  ]);
  const data = await getSafeToPay(companyId, undefined, await getDateFormat());
  const { result, cash } = data;

  return (
    <div>
      <PageHeader
        title="Safe to pay yourself"
        description="How much the company could pay out in dividends today without running short of cash or paying more than its profits allow."
      />

      {!cash.known ? (
        <Callout className="mt-6 max-w-2xl">
          Alfa doesn&apos;t know the company&apos;s bank balance yet.{" "}
          <Link href="/transactions" className="underline">
            Import a bank statement
          </Link>{" "}
          that has a balance column, or set opening cash in{" "}
          <Link href="/settings/business" className="underline">
            Settings
          </Link>
          .
        </Callout>
      ) : null}

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:max-w-5xl">
        <Card>
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm text-muted">Safe to pay today</p>
            <ExplainFigure figure="safe_to_pay.now" label="Safe to pay today" className="-mr-2 -mt-1" />
          </div>
          <p className="mt-1 font-display text-4xl font-semibold tabular-nums">
            {formatGBP(result.safeNowPence)}
          </p>
          <p className="mt-2 text-sm text-muted">
            {result.limitedBy === "reserves"
              ? "Limited by profits available to distribute."
              : "Limited by cash after what the company owes."}
          </p>
          {canDeclare && result.safeNowPence > 0 ? (
            <Link
              href={`/dividends/new?amount=${(result.safeNowPence / 100).toFixed(2)}`}
              className={`${buttonClasses("primary")} mt-4`}
            >
              <Plus className="h-4 w-4" />
              Declare a dividend
            </Link>
          ) : null}
        </Card>
        <Card>
          <p className="text-sm text-muted">By <DisplayDate value={data.until} />, if clients pay on time</p>
          <p className="mt-1 font-display text-4xl font-semibold tabular-nums">
            {formatGBP(result.safeLaterPence)}
          </p>
          <p className="mt-2 text-sm text-muted">
            Adds {formatGBP(result.expectedInPence)} expected in.
            {result.laterLimitedBy === "reserves" ? " Limited by profits available." : ""}
          </p>
        </Card>
      </section>

      {data.split.length > 1 ? (
        <p className="mt-4 text-sm text-muted">
          Split by shareholding today:{" "}
          {data.split.map((s) => `${s.name} ${formatGBP(s.amountPence)}`).join(", ")}.
        </p>
      ) : null}

      <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,36rem)_minmax(0,28rem)] lg:items-start">
        <section>
          <h2 className="font-display text-lg font-semibold">How it&apos;s worked out</h2>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 text-sm">
            <Row label="Cash at bank" pence={cash.known ? cash.cashPence : 0}>
              {cash.known ? (
                <span className="block text-xs">
                  {cash.source === "statement"
                    ? <>From the latest statement balance, <DisplayDate value={cash.asOf} /></>
                    : <>Opening cash plus transactions to <DisplayDate value={cash.asOf} /></>}
                </span>
              ) : null}
            </Row>
            {data.vatRegistered ? (
              <Row
                label={
                  <span className="inline-flex items-center gap-1">
                    VAT owed
                    <ExplainFigure figure="safe_to_pay.vat_owed" label="VAT owed" className="size-6" />
                  </span>
                }
                pence={result.vatOwedPence}
                sign="−"
              >
                <Parts parts={data.vatParts} />
                {data.vatCheckedWithHmrcAt ? (
                  <span className="block text-xs">
                    What&apos;s owed for filed returns is HMRC&apos;s figure, checked{" "}
                    <DisplayDate value={data.vatCheckedWithHmrcAt.toISOString().slice(0, 10)} />
                  </span>
                ) : null}
              </Row>
            ) : null}
            <Row
              label={
                <span className="inline-flex items-center gap-1">
                  <Term id="corporationTax" />
                  <ExplainFigure
                    figure="safe_to_pay.corporation_tax"
                    label="Corporation Tax"
                    className="size-6"
                  />
                </span>
              }
              pence={result.corporationTaxPence}
              sign="−"
            >
              <Parts parts={data.taxParts} />
            </Row>
            <Row label="Reimbursements owed to the team" pence={result.billsDuePence} sign="−" />
            <Row
              label={`Buffer: ${data.bufferMonths} month${data.bufferMonths === 1 ? "" : "s"} of spending`}
              pence={result.bufferPence}
              sign="−"
            >
              <span className="block text-xs">
                Average {formatGBP(data.monthlySpendPence)} a month over the last 3 months
              </span>
            </Row>
            <Row label="Free cash" pence={result.freeCashPence} strong />
            <Row
              label={
                <span className="inline-flex items-center gap-1">
                  Profits available to distribute
                  <ExplainFigure
                    figure="reserves.available"
                    label="Profits available to distribute"
                    className="size-6"
                  />
                </span>
              }
              pence={result.reservesPence}
            >
              <span className="block text-xs">
                <Link href="/reserves" className="underline">
                  Tax &amp; reserves
                </Link>
                {data.hasOpeningBalances ? "" : " (add opening balances if you traded before Alfa)"}
              </span>
            </Row>
            <Row label="Safe to pay today" pence={result.safeNowPence} strong>
              <span className="block text-xs font-normal text-muted">The lower of the two</span>
            </Row>
          </dl>

          <h3 className="mt-8 text-sm font-medium">
            Expected in by <DisplayDate value={data.until} />
          </h3>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
            {data.expectedParts.map((p) => (
              <Row key={p.label} label={p.label} pence={p.pence} />
            ))}
          </dl>

          <p className="mt-6 text-xs text-muted">
            An estimate to help you decide, not advice. It assumes{" "}
            {data.vatRegistered ? <>last quarter&apos;s VAT and </> : null}last year&apos;s
            corporation tax {data.vatRegistered ? "are" : "is"} unpaid until{" "}
            {data.vatRegistered ? "their deadlines" : "its deadline"}, and doesn&apos;t include
            PAYE, supplier bills not yet in Alfa, or money the company owes directors. Check with
            your accountant before paying a large dividend. See the{" "}
            <Link href="/forecast" className="underline">
              cash forecast
            </Link>{" "}
            for how cash moves over the next 13 weeks.
          </p>
        </section>

        {canManage ? (
          <section className={cardClasses()}>
            <h2 className="mb-4 font-display text-lg font-semibold">Assumptions</h2>
            <SafeToPayAssumptionsForm
              vatRegistered={data.vatRegistered}
              vatQuarterEndMonth={data.vatQuarterEndMonth}
              bufferMonths={data.bufferMonths}
            />
          </section>
        ) : null}
      </div>
    </div>
  );
}
