import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { ForecastView } from "@/components/forecast/forecast-view";
import { getBroughtForwardDebtsPence, getForecastInputs } from "@/lib/forecast/queries";
import { formatGBP } from "@/lib/money";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "Cash forecast" };

const SPEND_BASIS = {
  expenses: "the average of expenses recorded over the last 12 weeks",
  bank: "the average money out of the bank over the last 12 weeks",
  none: "nothing yet, as there are no expenses or bank transactions",
} as const;

export default async function ForecastPage() {
  const { companyId, entityType } = await guardTenantPage("reports:read");
  const [inputs, oldDebtsPence] = await Promise.all([
    getForecastInputs(companyId),
    getBroughtForwardDebtsPence(companyId),
  ]);
  const isLtd = entityType === "limited_company";

  return (
    <div>
      <PageHeader
        title="Cash forecast"
        description={
          <>
            Cash at the end of each of the next 13 weeks, from the money you&apos;re owed and the
            bills you know about.
          </>
        }
      />

      {oldDebtsPence > 0 ? (
        <Callout className="mt-6 max-w-2xl">
          Week one includes {formatGBP(oldDebtsPence)} still owed on invoices brought forward from
          before your cutover. These may be slow to collect, so treat that week as optimistic.
        </Callout>
      ) : null}

      {!inputs.cash.known ? (
        <Callout className="mt-6 max-w-2xl">
          Alfa doesn&apos;t know the bank balance yet, so this starts from £0.{" "}
          <Link href="/transactions" className="underline">
            Import a bank statement
          </Link>{" "}
          with a balance column, or set opening cash in{" "}
          <Link href="/settings/business" className="underline">
            Settings
          </Link>
          .
        </Callout>
      ) : null}

      <div className="mt-6">
        <ForecastView
          openingCashPence={inputs.cash.known ? inputs.cash.cashPence : 0}
          cashKnown={inputs.cash.known}
          firstWeekStart={inputs.firstWeekStart}
          events={inputs.events}
          weeklySpendPence={inputs.weeklySpendPence}
          clients={inputs.clients}
        />
      </div>

      <section className="mt-10 max-w-2xl text-sm text-muted">
        <h2 className="font-display text-lg font-semibold text-foreground">What&apos;s included</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Starting cash:{" "}
            {inputs.cash.known ? (
              <>
                {formatGBP(inputs.cash.cashPence)}{" "}
                {inputs.cash.source === "statement"
                  ? "from the latest statement balance on "
                  : "from opening cash plus transactions to "}
                <DisplayDate value={inputs.cash.asOf} />
              </>
            ) : (
              "unknown"
            )}
            .
          </li>
          <li>Unpaid invoices, on their due date. Overdue ones are counted in the first week.</li>
          <li>Order milestones and recurring invoices, paid after your usual payment terms.</li>
          {inputs.vatRegistered ? (
            <li>VAT returns, with this quarter projected from the VAT so far.</li>
          ) : null}
          {isLtd ? <li>Corporation tax and dividends declared for future dates.</li> : null}
          <li>Supplier bills not paid yet, on their due date. Overdue ones are counted in the first week.</li>
          <li>Reimbursements owed to the team, in the first week.</li>
          <li>
            Regular spending of {formatGBP(inputs.weeklySpendPence)} a week:{" "}
            {SPEND_BASIS[inputs.spendBasis]}.
          </li>
        </ul>
        <p className="mt-3">
          Not included: payroll and PAYE, and supplier bills not yet recorded in Alfa. Use the
          what-ifs to add them.
        </p>
      </section>
    </div>
  );
}
