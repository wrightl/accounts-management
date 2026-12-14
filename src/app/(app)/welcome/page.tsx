import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { guardTenantPage } from "@/lib/auth";
import { bankFeedsEnabled } from "@/lib/bank/feeds/config";
import {
  firstWinChoices,
  isFirstWinPath,
  type FirstWinPath,
} from "@/lib/first-win/paths";
import { bankPaymentCount, hasAccountant, isNewCompany } from "@/lib/first-win/queries";
import { skipFirstWin } from "@/actions/first-win";
import { getGettingStarted } from "@/lib/getting-started/queries";
import { getMenuState } from "@/lib/menu/queries";
import { bundlesFor } from "@/lib/menu/features";
import { stepsFor } from "@/lib/data-onboarding/steps";
import { getDateFormat } from "@/lib/date-format.server";
import { todayIsoDate } from "@/lib/dates";
import { ensureLocalUser } from "@/lib/users";
import { HistoryChecklist } from "@/components/data-onboarding/history-checklist";
import { HideGettingStartedButton } from "@/components/getting-started/hide-getting-started-button";
import { BringBackGettingStartedButton } from "@/components/getting-started/bring-back-getting-started-button";
import { MenuQuestionsCard } from "@/components/menu/menu-questions-card";
import { PageHeader } from "@/components/ui/page-header";
import { AccountantInvite } from "@/components/first-win/accountant-invite";
import { FinishFirstWinButton } from "@/components/first-win/finish-button";
import { FirstInvoiceForm } from "@/components/first-win/first-invoice-form";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Getting started: one place for everything new. The first step ("What would
 * help most right now?"), the history checklist and, for people who never
 * answered them, the menu questions. It stays in the menu until the person
 * hides it or everything is done. `?path=` opens one first step, and still
 * works after it is settled, so a link back from another page lands.
 */
export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const session = await guardTenantPage("accounts:write");
  const { companyId, entityType, allows } = session;
  const sp = await searchParams;
  const path: FirstWinPath | null = isFirstWinPath(sp.path) ? sp.path : null;

  if (path) {
    // The first step is for a new company only, as the chooser is (offerFirstWin).
    if (!(await isNewCompany(companyId))) redirect("/dashboard");
    return (
      <div className="mx-auto max-w-2xl space-y-8">
        <PathView path={path} companyId={companyId} entityType={entityType} />
        <SkipFirstStep />
      </div>
    );
  }

  const userId = session.localUserId ?? (await ensureLocalUser(session));
  const started = await getGettingStarted({ userId, companyId, entityType, fmt: await getDateFormat() });
  // Say why there's nothing here, rather than bounce: a "Back to checklist" link from a
  // step's page, or an old bookmark, still lands somewhere that makes sense.
  if (!started.visible) return <GettingStartedClosed hidden={started.hidden} />;
  const menuQuestionsOpen = (await getMenuState(userId, companyId)).enabled === null;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Getting started"
        description="Everything to set Alfa up, in one place. Do it in any order, at your own pace."
      />
      <div className="space-y-6">
        {started.firstStepOpen ? (
          <Card className="space-y-4">
            <Choices
              entityType={entityType}
              showInvite={allows("users:manage") && !(await hasAccountant(companyId))}
            />
            <SkipFirstStep />
          </Card>
        ) : null}
        {started.historyOpen ? (
          <Card>
            <HistoryChecklist
              view={started.history}
              canWrite
              allowedSteps={stepsFor(entityType)
                .filter((step) => allows(step.permission))
                .map((step) => step.id)}
              today={todayIsoDate()}
            />
          </Card>
        ) : null}
        {menuQuestionsOpen ? <MenuQuestionsCard bundles={bundlesFor(entityType)} /> : null}
        <div className="border-t border-border pt-6">
          <p className="mb-3 text-sm text-muted">
            When you know your way around, hide this page. It comes back from Settings if you want it.
          </p>
          <HideGettingStartedButton />
        </div>
      </div>
    </div>
  );
}

/** Getting started has nothing to show this person: they hid it, or everything is done. */
function GettingStartedClosed({ hidden }: { hidden: boolean }) {
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Getting started"
        description={
          hidden
            ? "You hid Getting started. Bring it back to see your first step and the history checklist again."
            : "Everything here is done: the first step is settled and the history checklist is put away."
        }
      />
      <div className="flex flex-wrap items-center gap-4">
        {hidden ? <BringBackGettingStartedButton /> : null}
        <Link href="/dashboard" className={buttonClasses(hidden ? "ghost" : "primary")}>
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}

function SkipFirstStep() {
  return (
    <form action={skipFirstWin}>
      <button type="submit" className="text-sm text-muted underline underline-offset-2">
        Skip the first step
      </button>
    </form>
  );
}

function Choices({
  entityType,
  showInvite,
}: {
  entityType: Parameters<typeof firstWinChoices>[0];
  showInvite: boolean;
}) {
  return (
    <>
      <div>
        <h2 className="font-display text-lg font-semibold">Your first step: what would help most right now?</h2>
        <p className="mt-1 text-sm text-muted">Pick one. Each takes a few minutes, and you can do the others later.</p>
      </div>
      <ul className="grid gap-3">
        {firstWinChoices(entityType).map((choice) => (
          <li key={choice.id}>
            <Link
              href={`/welcome?path=${choice.id}`}
              className="block rounded-2xl border border-border bg-surface p-5 transition hover:border-navy hover:shadow-sm"
            >
              <span className="block font-display text-lg font-semibold">{choice.title}</span>
              <span className="mt-1 block text-sm text-muted">{choice.description}</span>
            </Link>
          </li>
        ))}
      </ul>
      {showInvite ? <AccountantInvite /> : null}
    </>
  );
}

async function PathView({
  path,
  companyId,
  entityType,
}: {
  path: FirstWinPath;
  companyId: string;
  entityType: Parameters<typeof firstWinChoices>[0];
}) {
  const choice = firstWinChoices(entityType).find((c) => c.id === path)!;
  const back = (
    <Link href="/welcome" className="inline-flex items-center gap-1 text-sm text-muted underline-offset-2 hover:underline">
      <ArrowLeft className="size-4" aria-hidden />
      Back to Getting started
    </Link>
  );

  if (path === "get_paid") {
    return (
      <>
        <div>
          {back}
          <h1 className="mt-2 font-display text-2xl font-semibold">{choice.title}</h1>
          <p className="mt-2 text-muted">{choice.description}</p>
        </div>
        <Card>
          <FirstInvoiceForm />
        </Card>
      </>
    );
  }

  const payments = await bankPaymentCount(companyId);
  const feeds = bankFeedsEnabled();
  const finishLabel =
    path === "sort_bank"
      ? "Sort my payments"
      : entityType === "limited_company"
        ? "See what's safe to pay myself"
        : "See my profit and tax so far";

  return (
    <>
      <div>
        {back}
        <h1 className="mt-2 font-display text-2xl font-semibold">{choice.title}</h1>
        <p className="mt-2 text-muted">{choice.description}</p>
      </div>
      <Card className="space-y-6">
        <section aria-labelledby="step-bank">
          <h2 id="step-bank" className="font-display text-base font-semibold">
            1. Bring in your bank
          </h2>
          {payments > 0 ? (
            <p role="status" className="mt-1 text-sm">
              Done: {payments} {payments === 1 ? "payment" : "payments"} in Alfa.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted">
                {feeds
                  ? "Connect your bank so payments come in by themselves. If it won't connect, upload a statement instead."
                  : "Upload a statement from your bank. Most UK banks' CSV files work as they come."}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {feeds ? (
                  <Link href="/settings/bank-feeds" className={buttonClasses("primary")}>
                    Connect your bank
                  </Link>
                ) : null}
                <Link
                  href="/transactions?import=1"
                  className={buttonClasses(feeds ? "secondary" : "primary")}
                >
                  Upload a statement
                </Link>
              </div>
              <p className="mt-2 text-xs text-muted">
                Come back here afterwards: Getting started, in your menu, picks up where you left off.
              </p>
            </>
          )}
        </section>
        <section aria-labelledby="step-result">
          <h2 id="step-result" className="font-display text-base font-semibold">
            2. {path === "sort_bank" ? "Accept Alfa's categories" : "See the result"}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {path === "sort_bank"
              ? "Alfa suggests a category for each payment. Accept the ones that are right, starting with your first ten."
              : "Every figure has \"Where did this come from?\" so you can see how it was worked out."}
          </p>
          <div className="mt-3">
            <FinishFirstWinButton path={path} label={finishLabel} disabled={payments === 0} />
          </div>
        </section>
      </Card>
    </>
  );
}
