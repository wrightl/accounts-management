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
import {
  bankPaymentCount,
  firstWinSettled,
  hasAccountant,
  isNewCompany,
} from "@/lib/first-win/queries";
import { skipFirstWin } from "@/actions/first-win";
import { AccountantInvite } from "@/components/first-win/accountant-invite";
import { FinishFirstWinButton } from "@/components/first-win/finish-button";
import { FirstInvoiceForm } from "@/components/first-win/first-invoice-form";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Straight after sign-up: "What would help most right now?" The person picks
 * one of three paths, each ending on a real result, or skips to the dashboard.
 */
export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { companyId, entityType, allows } = await guardTenantPage("accounts:write");
  const sp = await searchParams;
  const path: FirstWinPath | null = isFirstWinPath(sp.path) ? sp.path : null;

  const [recent, settled] = await Promise.all([isNewCompany(companyId), firstWinSettled(companyId)]);
  // Only offered to a new company, and only until it's done or skipped; a path
  // opened on purpose still works, so a link back from another page lands.
  if (!recent || (settled && !path)) redirect("/dashboard");

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      {path ? (
        <PathView path={path} companyId={companyId} entityType={entityType} />
      ) : (
        <Choices
          entityType={entityType}
          showInvite={allows("users:manage") && !(await hasAccountant(companyId))}
        />
      )}
      <form action={skipFirstWin}>
        <button type="submit" className="text-sm text-muted underline underline-offset-2">
          Skip for now and go to the dashboard
        </button>
      </form>
    </div>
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
        <h1 className="font-display text-2xl font-semibold">What would help most right now?</h1>
        <p className="mt-2 text-muted">Pick one. Each takes a few minutes, and you can do the others later.</p>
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
      Choose something else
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
                Come back here afterwards: the Overview has a link to pick up where you left off.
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
