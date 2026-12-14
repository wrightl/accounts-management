import { cookies } from "next/headers";
import { bankFeedsEnabled } from "@/lib/bank/feeds/config";
import { DEMO_BLOCKED_PERMISSIONS } from "@/lib/demo/guard";
import { hmrcConnectEnabled } from "@/lib/hmrc/config";
import { redirect } from "next/navigation";
import { hasDatabaseClient } from "@/db";
import { allowed, requireUser, safeCurrentUser } from "@/lib/auth";
import { isPlatformAdmin } from "@/lib/platform";
import { ensureLocalUser, findLocalUser, listUserMemberships } from "@/lib/users";
import { requireCurrentTerms } from "@/lib/terms";
import { countOverdueInvoices } from "@/lib/invoices/queries";
import { getCompanySettings } from "@/lib/settings/queries";
import { getPlatformSettings } from "@/lib/platform-settings";
import {
  NAV_COLLAPSED_COOKIE,
  NAV_GROUPS,
  filterNavGroups,
  hiddenNavGroups,
  visibleSettingsPages,
  type NavFilter,
} from "@/components/dashboard/nav";
import { getMenuFeatures } from "@/lib/menu/queries";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { DashboardShell } from "@/components/dashboard/shell";
import { DateFormatProvider } from "@/components/date-format-provider";
import { SyncUiPrefsCookie } from "@/components/users/sync-ui-prefs-cookie";
import { HmrcClientDetailsCookie } from "@/components/hmrc/client-details-cookie";
import { parseUiPrefs } from "@/lib/ui-prefs";
import { getGettingStarted } from "@/lib/getting-started/queries";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let user = await requireUser();
  const clerkUser = await safeCurrentUser();
  const avatarUrl = clerkUser?.imageUrl ?? null;
  let localUserId: string | null = user.localUserId;
  let uiPrefsRaw: Record<string, unknown> | undefined;
  if (hasDatabaseClient()) {
    localUserId = await ensureLocalUser(user);
    const local = await findLocalUser(user.userId);
    // A support view keeps the company and role getCurrentUser gave it, not
    // the platform admin's own (they may have no company, or a different one).
    if (local && !user.support) {
      user = {
        ...user,
        role: local.role,
        name: user.name ?? local.name,
        companyId: local.companyId,
        localUserId: local.id,
      };
      localUserId = local.id;
      uiPrefsRaw = local.uiPrefs;
    }
    // Invited users, demo copies and existing users all come in here, so it is where they agree.
    requireCurrentTerms(user, local, "/dashboard");
  }

  if (!user.companyId) {
    redirect(isPlatformAdmin(user) ? "/platform" : "/onboarding");
  }

  if (hasDatabaseClient()) {
    const { getDb } = await import("@/db");
    const { eq } = await import("drizzle-orm");
    const { companyBilling } = await import("@/db/schema");
    const db = getDb();
    const [billing] = await db
      .select({
        status: companyBilling.status,
        stripeSubscriptionId: companyBilling.stripeSubscriptionId,
      })
      .from(companyBilling)
      .where(eq(companyBilling.companyId, user.companyId))
      .limit(1);
    if (
      billing &&
      billing.status === "unpaid" &&
      !billing.stripeSubscriptionId
    ) {
      redirect("/subscribe");
    }
  }

  const company = await getCompanySettings(user.companyId);
  const memberships =
    localUserId && hasDatabaseClient()
      ? await listUserMemberships(localUserId)
      : [];

  const enabledFeatures =
    localUserId && hasDatabaseClient()
      ? await getMenuFeatures(localUserId, user.companyId)
      : null;
  const navFilter: NavFilter = {
    // Through allowed(), so a support view shows only what it may open. A demo
    // company also hides what it refuses (see DEMO_BLOCKED_PERMISSIONS).
    permissionCheck: (permission) =>
      allowed(user, permission) && !(company.isDemo && DEMO_BLOCKED_PERMISSIONS.has(permission)),
    entityType: user.entityType ?? company.entityType,
    aiAvailable: aiGatewayConfigured(),
    enabledFeatures,
    vatRegistered: company.vatRegistered,
  };

  // Getting started (the first step and the history checklist) is in the menu
  // until it's done or the person hides it. Not in a support view: it is
  // someone else's company.
  let gettingStartedOpen = false;
  if (localUserId && hasDatabaseClient() && !user.support && navFilter.permissionCheck("accounts:write")) {
    try {
      const started = await getGettingStarted({
        userId: localUserId,
        companyId: user.companyId,
        entityType: user.entityType ?? company.entityType,
        fmt: parseUiPrefs(uiPrefsRaw).dateFormat,
      });
      gettingStartedOpen = started.visible;
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "getting_started_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  navFilter.gettingStartedOpen = gettingStartedOpen;

  const groups = filterNavGroups(NAV_GROUPS, navFilter);
  const hiddenGroups = hiddenNavGroups(NAV_GROUPS, navFilter);
  const settingsPages = visibleSettingsPages(navFilter.permissionCheck, {
    hmrc: hmrcConnectEnabled(),
    bankFeeds: bankFeedsEnabled(),
  });
  const navCollapsed =
    (await cookies()).get(NAV_COLLAPSED_COOKIE)?.value === "1";

  let overdueInvoiceCount = 0;
  if (
    hasDatabaseClient() &&
    allowed(user, "accounts:read")
  ) {
    try {
      overdueInvoiceCount = await countOverdueInvoices(user.companyId, { chasableOnly: true });
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "overdue_invoice_count_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  let maintenanceBanner: string | null = null;
  let billingBanner: Awaited<
    ReturnType<typeof import("@/lib/billing/queries").getBillingBanner>
  > = null;
  if (hasDatabaseClient()) {
    try {
      const settings = await getPlatformSettings();
      maintenanceBanner = settings.maintenanceBanner;
    } catch {
      maintenanceBanner = null;
    }
    try {
      const { getBillingBanner } = await import("@/lib/billing/queries");
      billingBanner = await getBillingBanner(user.companyId, parseUiPrefs(uiPrefsRaw).dateFormat);
    } catch {
      billingBanner = null;
    }
  }

  const showPlatformLink = isPlatformAdmin(user);
  const uiPrefs = parseUiPrefs(uiPrefsRaw);

  return (
    <>
      <SyncUiPrefsCookie prefs={uiPrefs} />
      {hmrcConnectEnabled() ? <HmrcClientDetailsCookie /> : null}
      <DateFormatProvider format={uiPrefs.dateFormat}>
        <DashboardShell
          groups={groups}
          hiddenGroups={hiddenGroups}
          settingsPages={settingsPages}
          canEditMenu={Boolean(localUserId && hasDatabaseClient())}
          role={user.role}
          userName={user.name}
          avatarUrl={avatarUrl}
          companyId={user.companyId}
          companyName={company.name}
          companyLogoUrl={company.logoUrl}
          memberships={memberships.map((m) => ({
            companyId: m.companyId,
            companyName: m.companyName,
            logoUrl: m.logoUrl,
            isDemo: m.isDemo,
          }))}
          navCollapsed={navCollapsed}
          overdueInvoiceCount={overdueInvoiceCount}
          showPlatformLink={showPlatformLink}
          supportBanner={
            user.support
              ? {
                  companyName: user.support.companyName,
                  endsAt: user.support.expiresAt.toISOString(),
                }
              : null
          }
          maintenanceBanner={maintenanceBanner}
          billingBanner={billingBanner}
          demoBanner={
            company.isDemo
              ? {
                  canReset: allowed(user, "settings:manage"),
                  expiresAt: company.demoExpiresAt ? company.demoExpiresAt.toISOString() : null,
                  ownCompany: memberships.some((m) => !m.isDemo),
                }
              : null
          }
          suspendedReason={
            company.suspendedAt
              ? company.suspendedReason ??
                "This company is suspended. Contact support for help."
              : null
          }
        >
          {children}
        </DashboardShell>
      </DateFormatProvider>
    </>
  );
}
