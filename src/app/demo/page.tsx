import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { Logo } from "@/components/brand/logo";
import { chooseOwnBusiness } from "@/actions/demo-intent";
import { DemoPicker } from "@/components/demo/demo-picker";
import { hasDatabaseClient } from "@/db";
import { DEMO_COPY_DAYS, findDemoCopy, hasRealCompany } from "@/lib/demo/copy";
import { isPlatformAdmin } from "@/lib/platform";
import { ensureLocalUser, findLocalUser } from "@/lib/users";
import { requireCurrentTerms } from "@/lib/terms";

export const dynamic = "force-dynamic";
/** Building a demo writes three years of books and their receipts. */
export const maxDuration = 300;

/**
 * Where a prospect picks a demo business to explore. Each gets their own copy,
 * built for them, that nobody else sees and that goes after a fortnight.
 */
export default async function DemoPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-up?demo=1");
  // A platform admin with no company uses the shared demo from the portal.
  if (isPlatformAdmin(user) && !user.companyId) redirect("/platform");

  let copies = { ltd: null as Date | null | undefined, sole_trader: null as Date | null | undefined };
  let ownCompany = false;
  if (hasDatabaseClient()) {
    const localUserId = await ensureLocalUser(user);
    requireCurrentTerms(user, await findLocalUser(user.userId), "/demo");
    const [ltd, soleTrader, real] = await Promise.all([
      findDemoCopy(localUserId, "ltd"),
      findDemoCopy(localUserId, "sole_trader"),
      hasRealCompany(localUserId),
    ]);
    copies = { ltd: ltd ? ltd.expiresAt : undefined, sole_trader: soleTrader ? soleTrader.expiresAt : undefined };
    ownCompany = real;
  }

  return (
    <main className="flex min-h-screen flex-col bg-canvas">
      <header className="flex items-center justify-between border-b border-border bg-surface px-6 py-4">
        <Logo size={36} />
        {ownCompany ? (
          <Link href="/dashboard" className="text-sm underline underline-offset-2">
            Back to your business
          </Link>
        ) : (
          // A form, not a link: it forgets they came for the demo, or onboarding sends them straight back here.
          <form action={chooseOwnBusiness}>
            <button type="submit" className="text-sm underline underline-offset-2">
              Set up your own business instead
            </button>
          </form>
        )}
      </header>
      <div className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
        <h1 className="font-display text-3xl font-semibold">Explore Alfa with a demo business</h1>
        <p className="mt-3 max-w-2xl text-muted">
          Each demo has three years of made-up books: clients, quotes, invoices, expenses with receipts, the bank,
          VAT returns and more. You get your own copy, so change anything you like. Nothing is sent to HMRC, clients
          or anyone else, and the copy is deleted after {DEMO_COPY_DAYS} days.
        </p>
        <DemoPicker
          needsName={!user.name?.trim()}
          existing={{
            ltd: copies.ltd === undefined ? null : { expiresAt: copies.ltd?.toISOString() ?? null },
            sole_trader:
              copies.sole_trader === undefined ? null : { expiresAt: copies.sole_trader?.toISOString() ?? null },
          }}
        />
      </div>
    </main>
  );
}
