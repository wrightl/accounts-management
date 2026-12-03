import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { getActiveSupportGrant } from "@/lib/support/access";
import { SupportAccessForm } from "@/components/settings/support-access-form";
import { SettingsPageHeader, SETTINGS_FORM_WIDTH } from "@/components/settings/settings-page-header";

export const metadata: Metadata = { title: "Security" };

export default async function SecuritySettingsPage() {
  const { companyId } = await guardTenantPage("support:grant");
  const grant = await getActiveSupportGrant(companyId);

  return (
    <div>
      <SettingsPageHeader
        title="Security"
        description="Who outside your business can see your books."
      />
      <div className={`${SETTINGS_FORM_WIDTH} space-y-6`}>
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold">Support access</h2>
          <p className="text-sm text-muted">
            Alfa staff can&apos;t see your books unless you let them. If you ask us for help, you
            can let support look for 24 hours or 7 days. They can only look: they can&apos;t
            change anything, send anything or file anything. Every page they open is shown in
            the{" "}
            <Link href="/audit" className="underline underline-offset-2">
              audit log
            </Link>
            , and you can turn access off at any time.
          </p>
          <SupportAccessForm
            active={
              grant
                ? {
                    expiresAt: grant.expiresAt.toISOString(),
                    createdAt: grant.createdAt.toISOString(),
                    firstUsedAt: grant.firstUsedAt ? grant.firstUsedAt.toISOString() : null,
                  }
                : null
            }
          />
        </section>
      </div>
    </div>
  );
}
