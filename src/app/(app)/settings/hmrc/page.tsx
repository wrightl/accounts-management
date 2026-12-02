import { notFound } from "next/navigation";
import { guardTenantPage } from "@/lib/auth";
import { hmrcConnectEnabled, hmrcItsaEnabled, missingHmrcScopes } from "@/lib/hmrc/config";
import { getHmrcConnectionStatus } from "@/lib/hmrc/connections";
import { getStoredVatObligations } from "@/lib/hmrc/vat-obligations";
import { getCompanySettings } from "@/lib/settings/queries";
import { HmrcConnectionPanel, type HmrcOutcome } from "@/components/settings/hmrc-connection-panel";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";

const OUTCOMES: readonly HmrcOutcome[] = ["connected", "denied", "expired", "failed", "forbidden", "unavailable"];

export default async function HmrcSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ hmrc?: string }>;
}) {
  const { companyId } = await guardTenantPage("tax:connect");
  if (!hmrcConnectEnabled()) notFound();
  const sp = await searchParams;
  const [status, stored, company] = await Promise.all([
    getHmrcConnectionStatus(companyId),
    getStoredVatObligations(companyId),
    getCompanySettings(companyId),
  ]);
  const openPeriods = (stored?.obligations ?? [])
    .filter((o) => o.status === "open")
    .map((o) => ({ periodStart: o.periodStart, periodEnd: o.periodEnd, dueDate: o.dueDate }));
  const outcome = OUTCOMES.find((o) => o === sp.hmrc) ?? null;

  return (
    <div>
      <SettingsPageHeader
        title="HMRC"
        description="Connect Alfa to HMRC so it can file your returns for you."
      />
      <HmrcConnectionPanel
        environment={status.environment}
        connected={status.connected}
        connectedAt={status.connectedAt?.toISOString() ?? null}
        grantExpiresAt={status.grantExpiresAt?.toISOString() ?? null}
        lastUsedAt={status.lastUsedAt?.toISOString() ?? null}
        daysLeft={status.daysLeft}
        outcome={outcome}
        vatRegistered={company.vatRegistered}
        vatSyncedAt={stored?.syncedAt.toISOString() ?? null}
        openVatPeriods={openPeriods}
        incomeTax={company.entityType === "sole_trader" && hmrcItsaEnabled()}
        needsIncomeTaxReconnect={
          status.connected && missingHmrcScopes(company.entityType, status.scopes).length > 0
        }
      />
    </div>
  );
}
