import { cookies } from "next/headers";
import { AuthFrame } from "@/components/brand/auth-frame";
import { RememberDemoIntent } from "@/components/demo/remember-demo-intent";
import { ClerkSignUp, SignUpWithPlan } from "@/components/signup/sign-up-with-plan";
import { getStripeCatalog } from "@/lib/billing/catalog";
import { DEMO_INTENT_COOKIE } from "@/lib/demo/intent";
import { parseSignupPlanQuery } from "@/lib/signup-plan";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; __clerk_ticket?: string; demo?: string }>;
}) {
  const params = await searchParams;
  // Invitees join an existing company, so skip the plan picker and onboarding.
  if (params.__clerk_ticket) {
    return (
      <AuthFrame>
        <ClerkSignUp forceRedirectUrl="/dashboard" />
      </AuthFrame>
    );
  }
  // Exploring the demo comes before choosing a plan: straight back to the demo picker.
  // Clerk's later steps (email code, Google callback) render here without `?demo`,
  // so the cookie set on the first step keeps them off the plan picker too.
  if (params.demo !== undefined || (await cookies()).get(DEMO_INTENT_COOKIE)) {
    return (
      <AuthFrame>
        <RememberDemoIntent />
        <ClerkSignUp forceRedirectUrl="/demo" prompt="Create an account to explore a demo business of your own." />
      </AuthFrame>
    );
  }
  const initialPlan = parseSignupPlanQuery(params.plan);
  let catalog = null;
  try {
    catalog = await getStripeCatalog();
  } catch {
    catalog = null;
  }

  return (
    <AuthFrame>
      <SignUpWithPlan catalog={catalog} initialPlan={initialPlan} />
    </AuthFrame>
  );
}
