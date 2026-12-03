import Link from "next/link";
import { cookies } from "next/headers";
import { hasRealCompany } from "@/lib/demo/copy";
import { DEMO_INTENT_COOKIE } from "@/lib/demo/intent";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { isPlatformAdmin } from "@/lib/platform";
import { ensureLocalUser, findLocalUser } from "@/lib/users";
import { requireCurrentTerms } from "@/lib/terms";
import { hasDatabaseClient } from "@/db";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { Logo } from "@/components/brand/logo";
import { getStripeCatalog } from "@/lib/billing/catalog";
import { companiesHouseConfigured } from "@/lib/companies-house/client";
import {
  SIGNUP_PLAN_COOKIE,
  parseSignupPlanCookie,
} from "@/lib/signup-plan";

export default async function OnboardingPage() {
  let user = await requireUser();
  let terms: Awaited<ReturnType<typeof findLocalUser>> = null;
  if (hasDatabaseClient()) {
    await ensureLocalUser(user);
    const local = await findLocalUser(user.userId);
    terms = local;
    if (local) {
      user = {
        ...user,
        role: local.role,
        name: user.name ?? local.name,
        companyId: local.companyId,
        localUserId: local.id,
      };
    }
  }

  if (isPlatformAdmin(user)) {
    redirect("/platform");
  }
  if (hasDatabaseClient()) {
    requireCurrentTerms(user, terms, "/onboarding");
  }
  // Someone exploring only a demo copy still sets up their own business here.
  if (user.companyId && (!user.localUserId || (await hasRealCompany(user.localUserId)))) {
    redirect("/dashboard");
  }

  const jar = await cookies();
  // Signed up from "Explore the demo": the demo picker, not company setup.
  // Opening a demo or choosing their own business clears this.
  if (jar.get(DEMO_INTENT_COOKIE)) {
    redirect("/demo");
  }
  const initialPlanChoice = parseSignupPlanCookie(
    jar.get(SIGNUP_PLAN_COOKIE)?.value,
  );

  let catalog = null;
  try {
    catalog = await getStripeCatalog();
  } catch {
    catalog = null;
  }

  return (
    <main className="flex min-h-screen flex-col bg-canvas">
      <header className="flex items-center justify-between border-b border-border bg-surface px-6 py-4">
        <Logo size={36} />
        <Link href="/demo" className="text-sm underline underline-offset-2">
          Try a demo business first
        </Link>
      </header>
      <div className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
        <OnboardingForm
          defaultEmail={user.email}
          defaultName={user.name}
          catalog={catalog}
          initialPlanChoice={initialPlanChoice}
          companiesHouseEnabled={companiesHouseConfigured()}
        />
      </div>
    </main>
  );
}
