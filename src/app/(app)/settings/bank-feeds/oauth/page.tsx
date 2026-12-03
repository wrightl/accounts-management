import { notFound } from "next/navigation";
import { guardTenantPage } from "@/lib/auth";
import { bankFeedsAccess } from "@/lib/bank/feeds/connect";
import { BankFeedsOAuthReturn } from "@/components/bank-feeds/oauth-return";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";

/**
 * Where UK banks send people back to after signing in on the bank's own site
 * or app, mid-way through Plaid Link. Must match the redirect URI registered
 * in the Plaid dashboard (see bankFeedsRedirectUri).
 */
export default async function BankFeedsOAuthPage() {
  const { companyId } = await guardTenantPage("accounts:write");
  if ((await bankFeedsAccess(companyId)) !== "available") notFound();
  return (
    <div>
      <SettingsPageHeader title="Connecting your bank" backHref="/settings/bank-feeds" backLabel="Bank feeds" />
      <BankFeedsOAuthReturn />
    </div>
  );
}
