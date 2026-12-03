import { notFound } from "next/navigation";
import { guardTenantPage } from "@/lib/auth";
import { isUuid } from "@/lib/labels/params";
import { parseProviderFromLegacyName } from "@/lib/bank/providers";
import { bankFeedsAccess, getLinkableAccounts } from "@/lib/bank/feeds/connect";
import { BankConnectionError } from "@/lib/bank/feeds/connections";
import { BankFeedError } from "@/lib/bank/feeds/types";
import { LinkAccountsForm } from "@/components/bank-feeds/link-accounts-form";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";
import { Callout } from "@/components/ui/callout";

export default async function LinkBankFeedAccountsPage({ params }: { params: Promise<{ id: string }> }) {
  const { companyId } = await guardTenantPage("accounts:write");
  if ((await bankFeedsAccess(companyId)) !== "available") notFound();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  let linkable;
  try {
    linkable = await getLinkableAccounts({ companyId, connectionId: id });
  } catch (err) {
    if (err instanceof BankConnectionError) notFound();
    if (err instanceof BankFeedError) {
      return (
        <div>
          <SettingsPageHeader title="Choose accounts" backHref="/settings/bank-feeds" backLabel="Bank feeds" />
          <Callout tone="warning" className="max-w-2xl">
            {err.kind === "reauth"
              ? "Your bank needs you to sign in again. Go back to Bank feeds and choose Sign in again."
              : "Alfa couldn't fetch your accounts from the bank just now. Try again in a few minutes."}
          </Callout>
        </div>
      );
    }
    throw err;
  }

  const institutionName = linkable.institutionName ?? "your bank";
  return (
    <div>
      <SettingsPageHeader
        title="Choose accounts"
        description={`Choose which accounts at ${institutionName} to import, and where they go in Alfa.`}
        backHref="/settings/bank-feeds"
        backLabel="Bank feeds"
      />
      <LinkAccountsForm
        connectionId={id}
        institutionName={institutionName}
        bankProvider={parseProviderFromLegacyName(linkable.institutionName)}
        feedAccounts={linkable.feedAccounts.map((a) => ({
          externalAccountId: a.externalAccountId,
          name: a.name,
          mask: a.mask,
          subtype: a.subtype,
          currency: a.currency,
          linkedBankAccountId: a.linkedBankAccountId,
        }))}
        alfaAccounts={linkable.alfaAccounts}
      />
    </div>
  );
}
