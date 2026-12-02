import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/platform";
import { hasDatabaseClient } from "@/db";
import { getDemoFunnel, getPlatformOverviewStats } from "@/lib/platform/queries";
import { getPlatformSettings } from "@/lib/platform-settings";
import { cn } from "@/lib/utils";
import { DisplayDate } from "@/components/date-format-provider";

export default async function PlatformOverviewPage() {
  await requirePlatformAdmin();

  if (!hasDatabaseClient()) {
    return (
      <div>
        <h1 className="font-display text-2xl font-semibold">Platform</h1>
        <p className="mt-2 text-muted">Connect a database to view ops stats.</p>
      </div>
    );
  }

  const funnelDays = 90;
  const [stats, settings, billingStats, funnel] = await Promise.all([
    getPlatformOverviewStats(),
    getPlatformSettings(),
    hasDatabaseClient()
      ? import("@/lib/platform/billing-queries").then((m) =>
          m.getPlatformBillingStats(),
        )
      : null,
    getDemoFunnel(funnelDays),
  ]);

  const cards = [
    {
      label: "Companies",
      value: stats.companies,
      href: stats.suspended ? "/platform/companies?filter=suspended" : "/platform/companies",
      note: stats.suspended ? `${stats.suspended} suspended` : undefined,
    },
    {
      label: "MRR (ex VAT)",
      value: billingStats
        ? `£${(billingStats.mrrPence / 100).toFixed(0)}`
        : "—",
      href: "/platform/billing",
      note: billingStats
        ? `${billingStats.trialing} on trial, ${billingStats.pastDue} past due`
        : undefined,
    },
    {
      label: "Errors (24h)",
      value: stats.errors24h,
      href: "/platform/logs?level=error",
      alert: stats.errors24h > 0,
    },
    {
      label: "Warnings (24h)",
      value: stats.warnings24h,
      href: "/platform/logs?level=warn",
    },
    {
      label: "Failed inbound",
      value: stats.failedInbound,
      href: "/platform/jobs?inboundStatus=failed",
      alert: stats.failedInbound > 0,
    },
    {
      label: "Failed sends",
      value: stats.failedSend,
      href: "/platform/jobs?sendStatus=failed",
      alert: stats.failedSend > 0,
    },
    {
      label: "Pending jobs",
      value: stats.pendingInbound + stats.pendingSend,
      href: "/platform/jobs?inboundStatus=pending&sendStatus=pending",
      note:
        stats.pendingInbound + stats.pendingSend > 0
          ? `${stats.pendingInbound} inbound, ${stats.pendingSend} to send`
          : undefined,
    },
  ];

  return (
    <div>
      <h1 className="font-display text-2xl font-semibold">Overview</h1>
      <p className="mt-1 text-muted">
        Platform health at a glance. Last daily cron:{" "}
        {settings.lastCronDailyAt ? <DisplayDate value={settings.lastCronDailyAt} withTime /> : "never"}
        .
      </p>

      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className={cn(
              "rounded-2xl border bg-white p-5 shadow-sm transition hover:border-navy/30",
              "alert" in card && card.alert ? "border-destructive/40" : "border-border",
            )}
          >
            <p className="text-sm text-muted">{card.label}</p>
            <p
              className={cn(
                "mt-2 font-display text-3xl font-semibold",
                "alert" in card && card.alert && "text-destructive",
              )}
            >
              {card.value}
            </p>
            {card.note ? (
              <p className="mt-1 text-xs text-warning">{card.note}</p>
            ) : null}
          </Link>
        ))}
      </div>

      <section className="mt-10">
        <h2 className="font-display text-lg font-semibold">Demo to customer</h2>
        <p className="mt-1 text-sm text-muted">
          People who started a demo copy in the last {funnelDays} days, and what they did next.{" "}
          <Link href="/platform/companies?filter=demo_copies" className="text-navy hover:underline">
            {funnel.liveCopies} {funnel.liveCopies === 1 ? "copy" : "copies"} live now
          </Link>
          .
        </p>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Demo copies started", value: funnel.started },
            { label: "People", value: funnel.prospects },
            {
              label: "Set up their own business",
              value: funnel.ownBusiness,
              note: percentOf(funnel.ownBusiness, funnel.prospects),
            },
            { label: "Paying now", value: funnel.paying, note: percentOf(funnel.paying, funnel.ownBusiness) },
          ].map((step) => (
            <div key={step.label} className="rounded-2xl border border-border bg-white p-5 shadow-sm">
              <dt className="text-sm text-muted">{step.label}</dt>
              <dd className="mt-2 font-display text-3xl font-semibold">{step.value}</dd>
              {step.note ? <dd className="mt-1 text-xs text-muted">{step.note}</dd> : null}
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/** "40% of the step before", or nothing when there's nothing to divide by. */
function percentOf(part: number, whole: number): string | undefined {
  return whole > 0 ? `${Math.round((part / whole) * 100)}% of the step before` : undefined;
}
