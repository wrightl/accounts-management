import Link from "next/link";
import { redirect } from "next/navigation";
import { hasDatabaseClient } from "@/db";
import { requireUser } from "@/lib/auth";
import { ensureLocalUser, findLocalUser } from "@/lib/users";
import { hasAcceptedCurrentTerms, safeNextPath } from "@/lib/terms";
import { Logo } from "@/components/brand/logo";
import { AcceptTermsForm } from "@/components/legal/accept-terms-form";

export const dynamic = "force-dynamic";

/**
 * Every route into the app passes through here until the person agrees to the
 * current Terms (with the data processing terms) and Privacy Notice.
 */
export default async function AcceptTermsPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const user = await requireUser();
  const { next: rawNext } = await searchParams;
  const next = safeNextPath(Array.isArray(rawNext) ? rawNext[0] : rawNext);

  let previousVersion: string | null = null;
  if (hasDatabaseClient()) {
    await ensureLocalUser(user);
    const local = await findLocalUser(user.userId);
    // Only the gates (requireCurrentTerms) send people here, so this page
    // doesn't ask termsGateApplies again: a platform operator with no company
    // is exempt in the app but is sent here to set one up, and must agree.
    if (hasAcceptedCurrentTerms(local)) {
      redirect(next);
    }
    previousVersion = local?.termsAcceptedVersion ?? null;
  } else {
    redirect(next);
  }

  return (
    <main className="flex min-h-screen flex-col bg-canvas">
      <header className="flex items-center border-b border-border bg-surface px-6 py-4">
        <Logo size={36} />
      </header>
      <div className="mx-auto w-full max-w-xl flex-1 space-y-6 px-6 py-12">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold">Before you continue</h1>
          {previousVersion ? (
            <p className="text-sm text-muted">
              We have updated our Terms of Service and Privacy Notice. Please read them and agree
              to carry on using Alfa.
            </p>
          ) : (
            <p className="text-sm text-muted">
              Alfa looks after your company&apos;s books, so we need your agreement to how we do
              that.
            </p>
          )}
        </div>
        <ul className="space-y-1 text-sm">
          <li>
            <Link href="/terms" target="_blank" rel="noopener" className="underline underline-offset-2">
              Terms of Service, including the data processing terms
            </Link>{" "}
            (opens in a new tab)
          </li>
          <li>
            <Link href="/privacy" target="_blank" rel="noopener" className="underline underline-offset-2">
              Privacy Notice
            </Link>{" "}
            (opens in a new tab)
          </li>
        </ul>
        <AcceptTermsForm next={next} />
      </div>
    </main>
  );
}
