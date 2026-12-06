import Link from "next/link";
import { redirect } from "next/navigation";
import { AgedReceivablesChart } from "@/components/dashboard/aged-receivables-chart";
import { AttentionPanel } from "@/components/dashboard/attention-panel";
import { CashVsInvoicedChart } from "@/components/dashboard/cash-vs-invoiced-chart";
import { HeroKpis } from "@/components/dashboard/hero-kpis";
import { ExplainFigure } from "@/components/ui/explain-figure";
import { PeriodChips } from "@/components/dashboard/period-chips";
import { allowed, requireUser } from "@/lib/auth";
import { getDashboardOverview } from "@/lib/dashboard/queries";
import { reportError } from "@/lib/errors/report";
import { getSafeToPay } from "@/lib/safe-to-pay/queries";
import { formatGBP } from "@/lib/money";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import { MenuSuggestionCard } from "@/components/menu/menu-suggestion-card";
import { MenuQuestionsCard } from "@/components/menu/menu-questions-card";
import { bundlesFor } from "@/lib/menu/features";
import {
  NAV_GROUPS,
  flattenNavItems,
  hiddenNavGroups,
} from "@/components/dashboard/nav";
import { getMenuState } from "@/lib/menu/queries";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { getMenuSuggestions, type MenuSuggestion } from "@/lib/menu/suggestions";
import { DisplayDate } from "@/components/date-format-provider";
import { getDateFormat } from "@/lib/date-format.server";
import { todayIsoDate } from "@/lib/dates";
import { DataOnboardingCard } from "@/components/data-onboarding/data-onboarding-card";
import { offerFirstWin } from "@/lib/first-win/queries";
import { getDataOnboarding, type DataOnboardingView } from "@/lib/data-onboarding/queries";
import { stepsFor } from "@/lib/data-onboarding/steps";
import { PageHeader } from "@/components/ui/page-header";
import { TodayCard } from "@/components/today/today-card";
import { getTodayList, type TodayList } from "@/lib/today/queries";
import { MonthSummaryCard } from "@/components/month-summary/month-summary-card";
import { latestMonthSummary } from "@/lib/month-summary/summaries";

type MenuPrompt =
  | { kind: "questions" }
  | { kind: "suggestion"; suggestion: MenuSuggestion; labels: string[] };

/**
 * The menu questions for someone who never answered them (an invited member),
 * otherwise the first suggestion to add a hidden page, based on the business's
 * data.
 */
async function loadMenuPrompt(
  user: Awaited<ReturnType<typeof requireUser>>,
): Promise<MenuPrompt | null> {
  if (!user.companyId || !user.localUserId) return null;
  const state = await getMenuState(user.localUserId, user.companyId);
  if (state.enabled === null) return { kind: "questions" };
  const hiddenItems = flattenNavItems(
    hiddenNavGroups(NAV_GROUPS, {
      permissionCheck: (permission) => allowed(user, permission),
      entityType: user.entityType,
      aiAvailable: aiGatewayConfigured(),
      enabledFeatures: state.enabled,
    }),
  );
  const [suggestion] = await getMenuSuggestions(user.companyId, {
    hidden: hiddenItems.flatMap((item) => (item.feature ? [item.feature] : [])),
    dismissed: state.dismissed,
  });
  if (!suggestion) return null;
  const labels = hiddenItems
    .filter((item) => item.feature && suggestion.features.includes(item.feature))
    .map((item) => item.label);
  return { kind: "suggestion", suggestion, labels };
}

export default async function DashboardOverview({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser();
  const sp = await searchParams;

  if (user.role === "pending") {
    return (
      <div>
        <PageHeader
          title={`Welcome${user.name ? `, ${user.name.split(" ")[0]}` : ""}`}
          description="An administrator needs to give you a role before you can see the books."
        />
      </div>
    );
  }

  // The Overview is built from day-to-day records; accountants start at Reports.
  if (!allowed(user, "accounts:read") && allowed(user, "filing:read")) {
    redirect("/reports");
  }

  let overview: Awaited<ReturnType<typeof getDashboardOverview>> | null = null;
  let loadError: string | null = null;
  let safeToPay: Awaited<ReturnType<typeof getSafeToPay>> | null = null;
  let menuPrompt: MenuPrompt | null = null;
  let todayList: TodayList | null = null;
  let monthSummary: Awaited<ReturnType<typeof latestMonthSummary>> = null;

  if (!allowed(user, "accounts:read")) {
    loadError = "no_permission";
  } else if (!user.companyId) {
    loadError = "no_company";
  } else {
    try {
      overview = await getDashboardOverview(user.companyId, user, sp.period);
      if (user.entityType === "limited_company" && allowed(user, "reports:read")) {
        // Secondary figure: never let it break the dashboard.
        safeToPay = await getSafeToPay(user.companyId, undefined, await getDateFormat()).catch(() => null);
      }
      // Secondary too: a failed suggestion must not break the dashboard.
      menuPrompt = await loadMenuPrompt(user).catch(() => null);
      todayList = await getTodayList(user.companyId, user.localUserId, (p) => allowed(user, p)).catch(
        (err) => {
          void reportError({
            source: "dashboard.today",
            error: err,
            companyId: user.companyId,
            actorUserId: user.localUserId,
          });
          return null;
        },
      );
      // Secondary: last month's summary, never breaking the dashboard.
      monthSummary = await latestMonthSummary(user.companyId).catch(() => null);
    } catch (err) {
      loadError = "query_failed";
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "dashboard_overview_failed",
          error: err instanceof Error ? err.message : String(err),
          cause:
            err instanceof Error && "cause" in err
              ? String((err as { cause?: unknown }).cause)
              : undefined,
        }),
      );
      void reportError({
        source: "dashboard.overview",
        error: err,
        companyId: user.companyId,
        actorUserId: user.localUserId,
      });
    }
  }

  // Shown even when the overview fails: new companies have the least to show.
  const canWrite = allowed(user, "accounts:write");
  let dataOnboarding: DataOnboardingView | null = null;
  if (user.companyId && allowed(user, "accounts:read")) {
    dataOnboarding = await getDataOnboarding(
      user.companyId,
      user.entityType,
      await getDateFormat(),
    ).catch((err) => {
      void reportError({
        source: "dashboard.data_onboarding",
        error: err,
        companyId: user.companyId,
        actorUserId: user.localUserId,
      });
      return null;
    });
  }
  // A new company that hasn't had its first win yet gets a way back to it.
  const firstWinOpen =
    user.companyId && canWrite
      ? await offerFirstWin(user.companyId).catch(() => false)
      : false;

  const showDataOnboarding =
    dataOnboarding !== null &&
    (dataOnboarding.status === "active" ||
      dataOnboarding.status === "paused" ||
      (dataOnboarding.status === "not_started" && canWrite));

  return (
    <div>
      <PageHeader
        title={`Welcome${user.name ? `, ${user.name.split(" ")[0]}` : ""}`}
        description={
          <>
            {overview ? <DisplayDate value={todayIsoDate()} /> : "Business overview"}
            {" · "}
            <Link
              href="/help"
              className="text-navy underline decoration-navy/30 underline-offset-2 hover:decoration-navy"
            >
              How to use this app
            </Link>
          </>
        }
        actions={
          overview ? (
            <PeriodChips current={overview.periodKey} pastYears={overview.pastYears} />
          ) : null
        }
      />

      {firstWinOpen ? (
        <p className="mb-6 rounded-2xl border border-border bg-wash px-4 py-3 text-sm">
          Pick up where you left off:{" "}
          <Link href="/welcome" className="font-medium text-navy underline underline-offset-2">
            finish your first step
          </Link>
          .
        </p>
      ) : null}

      {showDataOnboarding && dataOnboarding ? (
        <DataOnboardingCard
          view={dataOnboarding}
          canWrite={canWrite}
          allowedSteps={stepsFor(user.entityType)
            .filter((step) => allowed(user, step.permission))
            .map((step) => step.id)}
          today={todayIsoDate()}
        />
      ) : null}

      {!overview ? (
        <p className="mt-6 text-sm text-muted">
          {loadError === "no_permission"
            ? "Your role cannot view dashboard metrics."
            : loadError === "no_company"
              ? "Complete onboarding to view dashboard metrics."
              : loadError === "query_failed"
                ? "Dashboard metrics could not be loaded. Refresh the page, or check /platform logs if this keeps happening."
                : "Dashboard metrics are unavailable."}
        </p>
      ) : (
        <>
          {menuPrompt?.kind === "questions" ? (
            <MenuQuestionsCard bundles={bundlesFor(user.entityType)} />
          ) : menuPrompt?.kind === "suggestion" ? (
            <MenuSuggestionCard
              suggestion={menuPrompt.suggestion}
              labels={menuPrompt.labels}
            />
          ) : null}
          {todayList ? <TodayCard list={todayList} className="mt-6" /> : null}
          {monthSummary ? (
            <MonthSummaryCard monthName={monthSummary.monthName} text={monthSummary.text} className="mt-6" />
          ) : null}
          <HeroKpis heroes={overview.heroes} period={overview.periodKey} />

          <section
            className={
              safeToPay
                ? "mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]"
                : "mt-6"
            }
          >
            <AttentionPanel items={overview.attention} />
            {safeToPay ? (
              <Card className="self-start">
                <div className="flex items-start justify-between gap-2">
                  <CardTitle>Safe to pay yourself</CardTitle>
                  <ExplainFigure
                    figure="safe_to_pay.now"
                    label="Safe to pay yourself"
                    className="-mr-2 -mt-1"
                  />
                </div>
                <CardValue>{formatGBP(safeToPay.result.safeNowPence)}</CardValue>
                <p className="mt-2 text-sm text-muted">
                  {safeToPay.cash.known
                    ? `${formatGBP(safeToPay.result.safeLaterPence)} in 30 days if clients pay on time.`
                    : "Import a bank statement to work this out."}
                </p>
                <Link href="/safe-to-pay" className="mt-2 inline-block text-sm underline">
                  How it&apos;s worked out
                </Link>
              </Card>
            ) : null}
          </section>

          <p className="simple-only mt-6 text-sm text-muted">
            Simple view is on, so charts are hidden.{" "}
            <Link
              href="/settings/menu"
              className="text-navy underline decoration-navy/30 underline-offset-2 hover:decoration-navy"
            >
              Show everything
            </Link>
          </p>

          <section className="full-only mt-6 grid gap-6 lg:grid-cols-2">
            <CashVsInvoicedChart
              data={overview.cashSeries}
              windowLabel={overview.chartWindowLabel}
            />
            <AgedReceivablesChart
              raw={overview.agedReceivables.raw}
              formatted={{
                current: overview.agedReceivables.current,
                d30: overview.agedReceivables.d30,
                d60: overview.agedReceivables.d60,
                d90: overview.agedReceivables.d90,
              }}
              overduePercent={overview.agedReceivables.overduePercent}
            />
          </section>
        </>
      )}
    </div>
  );
}
