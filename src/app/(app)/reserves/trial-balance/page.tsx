import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { TrialBalanceImport } from "@/components/ledger/trial-balance-import";
import { SetupStepBanner } from "@/components/data-onboarding/setup-step-banner";
import { PageHeader } from "@/components/ui/page-header";
import { financialYearStartDate, todayIsoDate } from "@/lib/dates";
import { addDays } from "@/lib/ledger/corporation-tax";
import { getLedgerSettings } from "@/lib/ledger/queries";

export const metadata: Metadata = { title: "Import a trial balance" };

export default async function TrialBalancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, entityType } = await guardTenantPage("filing:read");
  const sp = await searchParams;
  if (entityType !== "limited_company") redirect("/reports");
  if (!(await hasPermission("books:lock"))) redirect("/reserves");

  const settings = await getLedgerSettings(companyId);
  const today = todayIsoDate();
  const lastYearEnd = addDays(financialYearStartDate(settings.financialYearEndMonth, today), -1);

  return (
    <div>
      <SetupStepBanner stepId="opening_balances" entityType={entityType} from={sp.from} />
      <Link
        href="/reserves#opening-balances"
        className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        Tax &amp; reserves
      </Link>
      <PageHeader
        title="Import a trial balance"
        description="Use the trial balance for the last day before your records in Alfa start, exported from Xero, QuickBooks or your accountant's software as a CSV. Alfa sets your opening reserves, director's loans and bank balances from it, and keeps every line for your accountant."
      />
      <TrialBalanceImport suggestedAsAt={settings.openingBalancesAsAt ?? lastYearEnd} today={today} />
    </div>
  );
}
