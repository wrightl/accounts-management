"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Role } from "@/lib/roles";
import { CompanyNavBrand, type CompanySwitcherOption } from "./company-nav-brand";
import { NAV_COLLAPSED_COOKIE, type NavGroup, type NavItem } from "./nav";
import { NavHelpLink, NavLinks } from "./nav-links";
import {
  NavCommandPalette,
  NavSearchTrigger,
  useNavCommandPalette,
} from "./nav-command-palette";
import {
  NavMobileDrawer,
  NavMobileMenuButton,
} from "./nav-mobile-drawer";
import { NavUserProfile } from "./nav-user-profile";
import { NavNotificationsBell } from "@/components/notifications/nav-notifications-bell";
import { calloutTones } from "@/components/ui/callout";
import { DemoBanner } from "@/components/dashboard/demo-banner";
import { SupportBanner } from "@/components/dashboard/support-banner";

function persistNavCollapsed(collapsed: boolean) {
  document.cookie = `${NAV_COLLAPSED_COOKIE}=${collapsed ? "1" : "0"}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export function DashboardShell({
  groups,
  hiddenGroups = [],
  settingsPages = [],
  canEditMenu = false,
  role,
  userName,
  avatarUrl,
  companyId,
  companyName,
  companyLogoUrl,
  memberships = [],
  navCollapsed: initialNavCollapsed,
  overdueInvoiceCount = 0,
  showPlatformLink = false,
  maintenanceBanner = null,
  suspendedReason = null,
  billingBanner = null,
  demoBanner = null,
  supportBanner = null,
  children,
}: {
  groups: NavGroup[];
  /** Pages hidden from this person's menu, still findable in search. */
  hiddenGroups?: NavGroup[];
  /** Settings hub destinations, findable in search. */
  settingsPages?: NavItem[];
  canEditMenu?: boolean;
  role: Role;
  userName: string | null;
  avatarUrl: string | null;
  companyId: string;
  companyName: string;
  companyLogoUrl: string | null;
  memberships?: CompanySwitcherOption[];
  navCollapsed: boolean;
  overdueInvoiceCount?: number;
  showPlatformLink?: boolean;
  maintenanceBanner?: string | null;
  suspendedReason?: string | null;
  /** Set in a demo company; `canReset` shows the reset button to admins. */
  demoBanner?: { canReset: boolean; expiresAt?: string | null; ownCompany?: boolean } | null;
  /** Set in a read-only support view (src/lib/support/access.ts). */
  supportBanner?: { companyName: string; endsAt: string } | null;
  billingBanner?: {
    tone: "info" | "warn" | "danger";
    message: string;
    ctaHref: string;
    ctaLabel: string;
  } | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(initialNavCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { open: commandOpen, setOpen: setCommandOpen } = useNavCommandPalette();

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current;
      persistNavCollapsed(next);
      return next;
    });
  }

  return (
    <div className="flex h-dvh overflow-clip">
      {/* clip, not hidden: a hidden box can still be scrolled by anchor jumps, which shifts the whole shell. */}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <aside
        id="dashboard-nav"
        className={cn(
          "hidden h-full shrink-0 flex-col overflow-hidden bg-navy text-white md:flex",
          "transition-[width] duration-200 ease-out",
          collapsed ? "w-16" : "w-64",
        )}
      >
        <div
          className={cn(
            "flex overflow-hidden",
            collapsed
              ? "flex-col items-center gap-1.5 px-1 py-5"
              : "items-center gap-1 py-6 pl-5 pr-2",
          )}
        >
          <CompanyNavBrand
            companyName={companyName}
            logoUrl={companyLogoUrl}
            companyId={companyId}
            memberships={memberships}
            collapsed={collapsed}
          />
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-controls="dashboard-nav"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            title={collapsed ? "Expand navigation" : "Collapse navigation"}
            className="inline-flex shrink-0 items-center justify-center rounded-full p-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>
        <nav
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden pb-3",
            collapsed ? "px-1.5" : "px-0",
          )}
        >
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
            <NavLinks
              groups={groups}
              pathname={pathname}
              collapsed={collapsed}
              overdueInvoiceCount={overdueInvoiceCount}
              className={collapsed ? undefined : "px-3"}
            />
          </div>
          <div className={cn("shrink-0 pt-2", collapsed ? "px-1.5" : "px-0")}>
            <NavSearchTrigger
              collapsed={collapsed}
              onClick={() => setCommandOpen(true)}
            />
            {showPlatformLink ? (
              <Link
                href="/platform"
                title="Platform"
                className={cn(
                  "mt-1 flex items-center rounded-full text-sm text-white/70 transition-colors hover:bg-white/5 hover:text-white",
                  collapsed ? "justify-center py-2" : "mx-3 px-3 py-2",
                )}
              >
                {collapsed ? "P" : "Platform"}
              </Link>
            ) : null}
            <div
              className={cn(
                "flex items-center",
                collapsed ? "mt-1 flex-col gap-0.5" : "mx-3 mt-1 gap-1",
              )}
            >
              <NavUserProfile
                collapsed={collapsed}
                role={role}
                userName={userName}
                avatarUrl={avatarUrl}
                active={pathname === "/profile"}
                className={
                  collapsed ? "mt-0" : "mx-0 mt-0 min-w-0 flex-1"
                }
              />
              <NavNotificationsBell collapsed={collapsed} />
              <NavHelpLink collapsed={collapsed} pathname={pathname} />
            </div>
          </div>
        </nav>
      </aside>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <NavMobileMenuButton
          onClick={() => setMobileOpen(true)}
          className="absolute left-4 top-4 z-10 bg-navy text-white shadow-sm hover:bg-navy/90"
        />
        {(maintenanceBanner || suspendedReason || billingBanner || demoBanner || supportBanner) && (
          <div className="shrink-0 space-y-0 border-b border-border">
            {supportBanner ? <SupportBanner {...supportBanner} /> : null}
            {demoBanner ? <DemoBanner {...demoBanner} /> : null}
            {maintenanceBanner ? (
              <div className={cn("px-6 py-2 text-sm text-foreground", calloutTones.warning)}>
                {maintenanceBanner}
              </div>
            ) : null}
            {suspendedReason ? (
              <div className={cn("px-6 py-2 text-sm text-foreground", calloutTones.danger)}>
                {suspendedReason}
              </div>
            ) : null}
            {billingBanner ? (
              <div
                data-billing-banner
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 px-6 py-2 text-sm text-foreground",
                  calloutTones[billingBanner.tone === "warn" ? "warning" : billingBanner.tone],
                )}
              >
                <span>{billingBanner.message}</span>
                <Link
                  href={billingBanner.ctaHref}
                  className="font-medium underline underline-offset-2"
                >
                  {billingBanner.ctaLabel}
                </Link>
              </div>
            ) : null}
          </div>
        )}
        <main
          id="main-content"
          className="min-h-0 flex-1 overflow-y-auto px-6 py-8 pt-16 md:pt-8"
          tabIndex={-1}
        >
          {children}
        </main>
      </div>

      <NavMobileDrawer
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        groups={groups}
        pathname={pathname}
        overdueInvoiceCount={overdueInvoiceCount}
        role={role}
        userName={userName}
        avatarUrl={avatarUrl}
        companyName={companyName}
        companyLogoUrl={companyLogoUrl}
        companyId={companyId}
        memberships={memberships}
        showPlatformLink={showPlatformLink}
        onSearch={() => {
          setMobileOpen(false);
          setCommandOpen(true);
        }}
      />

      <NavCommandPalette
        groups={groups}
        hiddenGroups={hiddenGroups}
        settingsPages={settingsPages}
        canEditMenu={canEditMenu}
        open={commandOpen}
        onOpenChange={setCommandOpen}
      />
    </div>
  );
}
