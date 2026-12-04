"use server";

import { canStoreUtr, sealUtr, UTR_NOT_CONFIGURED_ERROR } from "@/lib/company-utr";
import { hasRealCompany } from "@/lib/demo/copy";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { companies, users } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  UI_PREFS_COOKIE,
  parseUiPrefs,
  serializeUiPrefsCookie,
} from "@/lib/ui-prefs";
import { requireActionUser } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { storeCompanyLogo } from "@/lib/company-logo";
import { uniquifyCompanySlug } from "@/lib/expenses/inbound-mailbox";
import { isPlatformAdmin } from "@/lib/platform";
import { ensureLocalUser, assignUserCompany, findLocalUser } from "@/lib/users";
import { TERMS_NOT_ACCEPTED_ERROR, hasAcceptedCurrentTerms } from "@/lib/terms";
import {
  onboardingRawFromFormData,
  parseOnboardingInput,
} from "@/lib/onboarding/schema";
import {
  SIGNUP_PLAN_COOKIE,
  parseSignupPlanCookie,
  type SignupPlanChoice,
} from "@/lib/signup-plan";
import {
  featuresFromAnswers,
  menuAnswersFromFormData,
} from "@/lib/menu/features";
import { setMenuFeatures } from "@/lib/menu/queries";
import { todayIsoDate } from "@/lib/dates";
import { lastFinishedTaxYear } from "@/lib/income-tax/mtd";
import type { ActionResult } from "@/actions/result";

async function readSignupPlanChoice(): Promise<SignupPlanChoice | null> {
  const jar = await cookies();
  return parseSignupPlanCookie(jar.get(SIGNUP_PLAN_COOKIE)?.value);
}

/**
 * Create the user's company and attach them as admin.
 * Idempotent if they already have a companyId (redirects to dashboard).
 * Trial starts a 30-day trial; paid tiers open Stripe Checkout.
 */
export async function completeOnboarding(
  formData: FormData,
): Promise<ActionResult> {
  const authz = await requireActionUser();
  if (!authz.ok) return authz;
  let session = authz.user;
  const localUserId = await ensureLocalUser(session);
  const local = await findLocalUser(session.userId);
  if (local) {
    session = {
      ...session,
      role: local.role,
      companyId: local.companyId,
      localUserId: local.id,
    };
  }

  if (isPlatformAdmin(session)) {
    return {
      ok: false,
      error: "Platform operators cannot join a company. Use the platform portal.",
    };
  }
  // A demo copy doesn't count: its owner still sets up their own business.
  if (session.companyId && (await hasRealCompany(localUserId))) {
    redirect("/dashboard");
  }
  // The page sends them to /accept-terms first; this stops the action being called around it.
  if (!hasAcceptedCurrentTerms(local)) {
    return { ok: false, error: TERMS_NOT_ACCEPTED_ERROR };
  }

  const planChoice = await readSignupPlanChoice();
  if (!planChoice) {
    return {
      ok: false,
      error: "Choose a subscription tier before finishing setup.",
    };
  }

  const parsed = parseOnboardingInput(onboardingRawFromFormData(formData));
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const db = getDb();
  const data = parsed.data;
  const utr = data.entityType === "sole_trader" ? data.utr : null;
  if (!canStoreUtr(utr)) {
    return { ok: false, error: UTR_NOT_CONFIGURED_ERROR, fieldErrors: { utr: UTR_NOT_CONFIGURED_ERROR } };
  }

  const prefix =
    data.name
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 4)
      .toUpperCase() || "INV";

  const slug = await uniquifyCompanySlug(data.name);

  const [company] = await db
    .insert(companies)
    .values({
      entityType: data.entityType,
      name: data.name,
      legalName: data.legalName,
      slug,
      companyNumber:
        data.entityType === "limited_company" ? data.companyNumber : null,
      utr: sealUtr(utr),
      // The Making Tax Digital check, against the last tax year to finish.
      itsaQualifyingIncome:
        data.entityType === "sole_trader" && data.mtdIncome !== null
          ? { [lastFinishedTaxYear(todayIsoDate())]: data.mtdIncome }
          : null,
      // A sole trader who keeps the default March year end uses the tax year, 6 April to 5 April.
      yearEndOnFifthApril:
        data.entityType === "sole_trader" && data.financialYearEndMonth === 3,
      ...(data.entityType === "limited_company"
        ? {
            incorporatedOn: data.incorporatedOn,
            accountsDue: data.accountsDue,
            confirmationStatementDue: data.confirmationStatementDue,
            directorNames: data.directorNames,
          }
        : {}),
      addressLines: data.addressLines,
      email: data.email ?? session.email,
      bankProvider: data.bankProvider,
      bankName: data.bankName,
      bankAccountName: (() => {
        const v = formData.get("bankAccountName");
        return typeof v === "string" && v.trim() ? v.trim() : null;
      })(),
      sortCode: (() => {
        const v = formData.get("sortCode");
        return typeof v === "string" && v.trim() ? v.trim() : null;
      })(),
      accountNumber: (() => {
        const v = formData.get("accountNumber");
        return typeof v === "string" && v.trim() ? v.trim() : null;
      })(),
      financialYearEndMonth: data.financialYearEndMonth,
      invoiceNumberPrefix: prefix.slice(0, 10) || "INV",
    })
    .returning();

  const logo = formData.get("logo");
  if (logo instanceof File && logo.size > 0) {
    const uploaded = await storeCompanyLogo(company.id, logo);
    if (!uploaded.ok) {
      return {
        ok: false,
        error: uploaded.error,
        fieldErrors: { logo: uploaded.error },
      };
    }
  }

  await assignUserCompany(localUserId, company.id, {
    role: "admin",
    name: data.userName,
  });
  await setMenuFeatures(
    localUserId,
    company.id,
    featuresFromAnswers(menuAnswersFromFormData(formData), data.entityType),
  );
  if (formData.get("easier") === "yes") {
    await turnOnEasierAlfa(localUserId);
  }

  const { clearSignupPlanCookie } = await import("@/actions/signup-plan");

  if (planChoice.plan === "trial") {
    const { startCompanyTrial } = await import("@/lib/billing/company-billing");
    await startCompanyTrial(company.id);

    try {
      const { sendBillingEmail } = await import("@/lib/billing/emails");
      await sendBillingEmail(
        company.id,
        "trial_welcome",
        `welcome_${company.id}`,
      );
    } catch {
      /* best-effort */
    }

    await writeAudit({
      companyId: company.id,
      actorUserId: localUserId,
      action: "onboarding.complete",
      entityType: "company",
      entityId: company.id,
      meta: { entityType: data.entityType, plan: "trial" },
    });

    await clearSignupPlanCookie();
    redirect("/dashboard");
  }

  const { startCompanyPaidSignup } = await import(
    "@/lib/billing/company-billing"
  );
  await startCompanyPaidSignup(
    company.id,
    planChoice.plan,
    planChoice.interval,
  );

  await writeAudit({
    companyId: company.id,
    actorUserId: localUserId,
    action: "onboarding.complete",
    entityType: "company",
    entityId: company.id,
    meta: {
      entityType: data.entityType,
      plan: planChoice.plan,
      interval: planChoice.interval,
    },
  });

  await clearSignupPlanCookie();

  const { startSignupCheckout } = await import("@/lib/billing/subscription-checkout");
  return startSignupCheckout({
    companyId: company.id,
    plan: planChoice.plan,
    interval: planChoice.interval,
    actorEmail: session.email,
  });
}

/**
 * Simple view and everyday words, from the onboarding question. Keeps the
 * person's other display settings, and sets the cookie so the first page
 * after onboarding already shows them.
 */
async function turnOnEasierAlfa(localUserId: string) {
  const db = getDb();
  const [row] = await db
    .select({ uiPrefs: users.uiPrefs })
    .from(users)
    .where(eq(users.id, localUserId))
    .limit(1);
  const prefs = { ...parseUiPrefs(row?.uiPrefs), view: "simple", language: "plain" } as const;
  await db.update(users).set({ uiPrefs: prefs }).where(eq(users.id, localUserId));
  (await cookies()).set(UI_PREFS_COOKIE, serializeUiPrefsCookie(prefs), {
    path: "/",
    maxAge: 31536000,
    sameSite: "lax",
    httpOnly: false,
  });
}
