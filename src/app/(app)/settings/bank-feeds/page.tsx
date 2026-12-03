import Link from "next/link";
import { notFound } from "next/navigation";
import { guardTenantPage } from "@/lib/auth";
import { serverEnv } from "@/env";
import { bankFeedsAccess, listBankConnections, syncInProgress } from "@/lib/bank/feeds/connect";
import { BankFeedsPanel, type BankFeedConnectionView } from "@/components/bank-feeds/bank-feeds-panel";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function BankFeedsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ feed?: string; reconfirm?: string }>;
}) {
  const { companyId } = await guardTenantPage("accounts:write");
  const access = await bankFeedsAccess(companyId);
  if (access === "not_enabled") notFound();
  const sp = await searchParams;

  const header = (
    <SettingsPageHeader
      title="Bank feeds"
      description="Connect your bank so new transactions arrive in Alfa each day, without downloading CSV statements."
    />
  );

  if (access === "not_entitled") {
    return (
      <div>
        {header}
        <Card className="max-w-2xl space-y-3">
          <p>Bank feeds aren&apos;t included in your plan. You can keep importing CSV statements on Transactions.</p>
          <Link href="/settings/billing" className={buttonClasses("primary")}>
            See plans
          </Link>
        </Card>
      </div>
    );
  }

  const now = new Date();
  const connections: BankFeedConnectionView[] = (await listBankConnections(companyId)).map((c) => ({
    id: c.id,
    institutionName: c.institutionName,
    status: c.status,
    consentExpiresAt: c.consentExpiresAt?.toISOString() ?? null,
    consentDaysLeft: c.consentExpiresAt
      ? Math.max(0, Math.ceil((c.consentExpiresAt.getTime() - now.getTime()) / DAY_MS))
      : null,
    lastSyncedAt: c.lastSyncedAt?.toISOString() ?? null,
    lastErrorMessage: c.lastErrorMessage,
    lastErrorCode: c.lastErrorCode,
    syncing: syncInProgress(c.latestRun, now),
    lastInserted: c.latestRun?.finishedAt && !c.latestRun.errorMessage ? c.latestRun.inserted : null,
    accounts: c.accounts,
  }));

  return (
    <div>
      {header}
      <BankFeedsPanel
        connections={connections}
        environment={serverEnv().PLAID_ENV}
        reconfirmed={sp.feed === "reconfirmed"}
        highlightId={connections.some((c) => c.id === sp.reconfirm) ? sp.reconfirm! : null}
      />
    </div>
  );
}
