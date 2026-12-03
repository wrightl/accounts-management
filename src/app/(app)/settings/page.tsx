import Link from "next/link";
import { bankFeedsEnabled } from "@/lib/bank/feeds/config";
import { hmrcConnectEnabled } from "@/lib/hmrc/config";
import { ChevronRight } from "lucide-react";
import { guardTenantPage } from "@/lib/auth";
import { can } from "@/lib/roles";
import { visibleSettingsPages, type SettingsPage } from "@/components/dashboard/nav";
import { NAV_ICONS } from "@/components/dashboard/nav-icons";
import { ReopenDataOnboardingButton } from "@/components/data-onboarding/reopen-data-onboarding-button";
import { getDataOnboardingRow } from "@/lib/data-onboarding/queries";
import { PageHeader } from "@/components/ui/page-header";
import { cardClasses, Card } from "@/components/ui/card";

const SECTIONS: { id: SettingsPage["section"]; label: string }[] = [
  { id: "you", label: "You" },
  { id: "business", label: "Business" },
  { id: "team", label: "Team and records" },
];

export default async function SettingsHubPage() {
  const session = await guardTenantPage("workspace:read");
  const pages = visibleSettingsPages((permission) => can(session.role, permission), {
    hmrc: hmrcConnectEnabled(),
    bankFeeds: bankFeedsEnabled(),
  });
  // Once hidden, the history checklist comes back from here.
  const onboarding = can(session.role, "accounts:write")
    ? await getDataOnboardingRow(session.companyId)
    : null;
  const canReopen = onboarding?.status === "dismissed" || onboarding?.status === "completed";

  return (
    <div>
      <PageHeader
        title="Settings"
        className="mb-8"
      />
      <div className="max-w-2xl space-y-8">
        {SECTIONS.map((section) => {
          const items = pages.filter((page) => page.section === section.id);
          if (items.length === 0) return null;
          return (
            <section key={section.id} aria-labelledby={`settings-${section.id}`}>
              <h2
                id={`settings-${section.id}`}
                className="mb-3 font-display text-lg font-semibold"
              >
                {section.label}
              </h2>
              <ul className={cardClasses("p-0 divide-y divide-border overflow-hidden")}>
                {items.map((page) => {
                  const Icon = NAV_ICONS[page.icon];
                  return (
                    <li key={page.href}>
                      <Link
                        href={page.href}
                        className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-wash"
                      >
                        <Icon className="h-5 w-5 shrink-0 text-muted" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium text-foreground">
                            {page.label}
                          </span>
                          <span className="block text-sm text-muted">
                            {page.description}
                          </span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {canReopen ? (
          <section aria-labelledby="settings-history">
            <h2 id="settings-history" className="mb-3 font-display text-lg font-semibold">
              History setup
            </h2>
            <Card className="flex flex-wrap items-center gap-4">
              <p className="min-w-0 flex-1 text-sm text-muted">
                The checklist for loading past bank statements, invoices, expenses and
                balances. Open it again on your dashboard.
              </p>
              <ReopenDataOnboardingButton />
            </Card>
          </section>
        ) : null}
      </div>
    </div>
  );
}
