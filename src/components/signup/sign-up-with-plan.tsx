"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SignUp } from "@clerk/nextjs";
import { saveSignupPlanChoice } from "@/actions/signup-plan";
import { SignupPlanPicker } from "@/components/signup/plan-picker";
import type { StripeCatalog } from "@/lib/billing/catalog-types";
import type { PricingPlan } from "@/lib/marketing-analytics";

export function ClerkSignUp({
  forceRedirectUrl,
  prompt = "Create your account to continue setup.",
}: {
  /** Overrides the provider's default of sending new sign-ups to onboarding. */
  forceRedirectUrl?: string;
  prompt?: string;
}) {
  return (
    <div className="w-full max-w-md">
      <p className="mb-4 text-center text-sm text-white/70">
        {prompt}
      </p>
      <SignUp forceRedirectUrl={forceRedirectUrl} />
      <p className="mt-4 text-center text-xs text-white/70">
        You&apos;ll be asked to agree to our{" "}
        <Link href="/terms" className="underline hover:text-white">
          Terms of Service
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="underline hover:text-white">
          Privacy Notice
        </Link>{" "}
        before you start.
      </p>
    </div>
  );
}

/**
 * When `initialPlan` is set (e.g. pricing plan card), persist the choice and
 * skip the picker. Otherwise the user must choose a tier before Clerk.
 */
export function SignUpWithPlan({
  catalog,
  initialPlan,
}: {
  catalog: StripeCatalog | null;
  initialPlan: PricingPlan | null;
}) {
  const [showClerk, setShowClerk] = useState(false);
  const [persisting, setPersisting] = useState(Boolean(initialPlan));
  const [persistError, setPersistError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialPlan) return;

    let cancelled = false;
    const fd = new FormData();
    fd.set("plan", initialPlan);
    if (initialPlan !== "trial") {
      fd.set("interval", "month");
    }

    void saveSignupPlanChoice(fd).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setPersistError(result.error);
        setPersisting(false);
        return;
      }
      setShowClerk(true);
      setPersisting(false);
    });

    return () => {
      cancelled = true;
    };
  }, [initialPlan]);

  if (persisting) {
    return (
      <p className="text-center text-sm text-white/75" aria-live="polite">
        Starting sign-up…
      </p>
    );
  }

  if (persistError) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-4">
        <p className="text-center text-sm text-destructive-on-dark" role="alert">
          {persistError}
        </p>
        <SignupPlanPicker
          catalog={catalog}
          initialPlan={initialPlan}
          onConfirmed={() => setShowClerk(true)}
        />
      </div>
    );
  }

  if (!showClerk) {
    return (
      <SignupPlanPicker
        catalog={catalog}
        initialPlan={initialPlan}
        onConfirmed={() => setShowClerk(true)}
      />
    );
  }

  return <ClerkSignUp />;
}
