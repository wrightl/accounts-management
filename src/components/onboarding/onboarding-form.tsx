"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { completeOnboarding } from "@/actions/onboarding";
import { lookupCompaniesHouse } from "@/actions/companies-house";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/form";
import { FormStickyActions } from "@/components/ui/form-sticky-actions";
import { scheduleFocusFirstFieldError } from "@/components/ui/focus-first-field-error";
import { useFieldErrors } from "@/components/ui/use-field-errors";
import { BusinessQuestions } from "@/components/onboarding/business-questions";
import { VatQuestion } from "@/components/onboarding/vat-question";
import { SignupPlanPicker } from "@/components/signup/plan-picker";
import { MenuQuestions } from "@/components/menu/menu-questions";
import { bundlesFor } from "@/lib/menu/features";
import {
  onboardingRawFromFormData,
  onboardingStepOf,
  onboardingStepsFor,
  parseOnboardingInput,
  type OnboardingStepId,
} from "@/lib/onboarding/schema";
import { cn } from "@/lib/utils";
import type { StripeCatalog } from "@/lib/billing/catalog-types";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";
import { lastFinishedTaxYear, mtdThreshold, taxYearWords } from "@/lib/income-tax/mtd";
import { formatGBP } from "@/lib/money";
import {
  suggestTradingName,
  type CompaniesHouseCompany,
} from "@/lib/companies-house/parse";
import {
  signupPlanLabel,
  type SignupPlanChoice,
} from "@/lib/signup-plan";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

type EntityChoice = "limited_company" | "sole_trader" | null;

const STEP_TITLES: Record<OnboardingStepId, string> = {
  essentials: "The essentials",
  tax: "Tax details",
  about: "About your business",
  work: "How you work",
};

/** Leave a skipped step's answers out, so the server's defaults apply. */
function dropStepFields(formData: FormData, fieldset: HTMLFieldSetElement | null) {
  if (!fieldset) return;
  for (const el of Array.from(fieldset.elements)) {
    const name = el.getAttribute("name");
    if (name) formData.delete(name);
  }
}

export function OnboardingForm({
  defaultEmail,
  defaultName,
  catalog,
  initialPlanChoice,
  companiesHouseEnabled = false,
}: {
  defaultEmail: string | null;
  defaultName: string | null;
  catalog: StripeCatalog | null;
  initialPlanChoice: SignupPlanChoice | null;
  /** Show the Companies House lookup (the server has an API key). */
  companiesHouseEnabled?: boolean;
}) {
  const [planChoice, setPlanChoice] = useState<SignupPlanChoice | null>(
    initialPlanChoice,
  );
  const [entityType, setEntityType] = useState<EntityChoice>(null);
  // The Making Tax Digital check asks about the last tax year to finish.
  const mtdYear = lastFinishedTaxYear(todayIsoDate());
  const mtdRule = mtdThreshold(mtdYear);
  const {
    fieldErrors,
    error,
    clearAll,
    clearField,
    applyFail,
    applyActionResult,
  } = useFieldErrors();
  const [yearEndMonth, setYearEndMonth] = useState("3");
  const [changingYearEnd, setChangingYearEnd] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  // Menu answers, so "keep Alfa simple" can answer No to every optional page
  // (the essentials only) where the person can see it and change any back.
  const [menuAnswers, setMenuAnswers] = useState<Record<string, boolean>>({});
  const [easier, setEasier] = useState(false);
  function chooseEasier(yes: boolean) {
    setEasier(yes);
    setMenuAnswers(
      yes ? Object.fromEntries(bundlesFor(entityType).map((b) => [b.id, false])) : {},
    );
  }
  const [found, setFound] = useState<CompaniesHouseCompany | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, startLookup] = useTransition();
  // The wizard: one form, every step mounted so answers survive Back and Next.
  const [step, setStep] = useState<OnboardingStepId>("essentials");
  const [skipped, setSkipped] = useState<ReadonlySet<OnboardingStepId>>(new Set());
  const [vat, setVat] = useState<"yes" | "no" | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const fieldsetRefs = useRef<Partial<Record<OnboardingStepId, HTMLFieldSetElement | null>>>({});

  function fieldValue(name: string): string {
    const el = formRef.current?.elements.namedItem(name);
    return el && "value" in el ? String(el.value) : "";
  }

  function setFieldValue(name: string, value: string) {
    const el = formRef.current?.elements.namedItem(name);
    if (el && "value" in el) el.value = value;
    clearField(name);
  }

  function lookUpCompany() {
    setLookupError(null);
    startLookup(async () => {
      const result = await lookupCompaniesHouse(fieldValue("companyNumber"));
      if (!result.ok) {
        setFound(null);
        setLookupError(result.error);
        return;
      }
      const c = result.company;
      setFieldValue("companyNumber", c.companyNumber);
      setFieldValue("legalName", c.companyName);
      if (!fieldValue("name").trim()) setFieldValue("name", suggestTradingName(c.companyName));
      if (c.yearEndMonth) setYearEndMonth(String(c.yearEndMonth));
      setChangingYearEnd(false);
      setFound(c);
    });
  }

  if (!planChoice) {
    return (
      <SignupPlanPicker
        catalog={catalog}
        initialPlan={null}
        tone="light"
        title="Choose your plan"
        subtitle="Select a subscription tier before setting up your business."
        onConfirmed={setPlanChoice}
      />
    );
  }

  if (!entityType) {
    return (
      <div className="space-y-6">
        <div>
          <p className="text-sm text-muted">
            Plan:{" "}
            <span className="font-medium text-foreground">
              {signupPlanLabel(planChoice)}
            </span>{" "}
            <button
              type="button"
              className="underline-offset-2 hover:underline"
              onClick={() => {
                setPlanChoice(null);
                setEntityType(null);
              }}
            >
              Change
            </button>
          </p>
          <h1 className="mt-2 font-display text-2xl font-semibold">
            Set up your business
          </h1>
          <p className="mt-2 text-muted">
            Choose how your business is registered. It takes a couple of
            minutes, and your logo, address and bank details can wait.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setEntityType("limited_company")}
            className="rounded-2xl border border-border bg-surface p-6 text-left transition hover:border-navy hover:shadow-sm"
          >
            <p className="font-display text-lg font-semibold">
              Limited company
            </p>
            <p className="mt-2 text-sm text-muted">
              Ltd with a Companies House number. Includes shareholders and
              dividends.
            </p>
          </button>
          <button
            type="button"
            onClick={() => setEntityType("sole_trader")}
            className="rounded-2xl border border-border bg-surface p-6 text-left transition hover:border-navy hover:shadow-sm"
          >
            <p className="font-display text-lg font-semibold">Sole trader</p>
            <p className="mt-2 text-sm text-muted">
              You trade as an individual. No share register, and your UTR is optional.
            </p>
          </button>
        </div>
      </div>
    );
  }

  const isLtd = entityType === "limited_company";
  const steps = onboardingStepsFor(entityType);
  const stepIndex = Math.max(steps.indexOf(step), 0);
  const isLastStep = stepIndex === steps.length - 1;

  function goTo(next: OnboardingStepId) {
    clearAll();
    setStep(next);
    window.scrollTo({ top: 0 });
    requestAnimationFrame(() => stepHeadingRef.current?.focus());
  }

  /** Errors that belong to this step, from the whole form's validation. */
  function errorsOnStep(id: OnboardingStepId): Record<string, string> | null {
    const parsed = parseOnboardingInput(
      onboardingRawFromFormData(new FormData(formRef.current!)),
    );
    if (parsed.ok) return null;
    const own = Object.entries(parsed.fieldErrors ?? {}).filter(
      ([field]) => onboardingStepOf(field) === id,
    );
    return own.length ? Object.fromEntries(own) : null;
  }

  function next() {
    const errors = errorsOnStep(step);
    if (errors) {
      applyFail({ error: "Check the highlighted answers.", fieldErrors: errors });
      scheduleFocusFirstFieldError(formRef.current, errors);
      return;
    }
    goTo(steps[stepIndex + 1]!);
  }

  function back() {
    const previous = steps[stepIndex - 1]!;
    // Going back to a skipped step means answering it after all.
    setSkipped((prev) => new Set([...prev].filter((id) => id !== previous)));
    goTo(previous);
  }

  function skip() {
    const nowSkipped = new Set([...skipped, step]);
    setSkipped(nowSkipped);
    if (isLastStep) submit(nowSkipped);
    else goTo(steps[stepIndex + 1]!);
  }

  /** An error found at the end opens the step that asks the field. */
  function showErrorsFrom(result: { error: string; fieldErrors?: Record<string, string> }) {
    const first = Object.keys(result.fieldErrors ?? {})[0];
    const target = first ? onboardingStepOf(first) : step;
    if (target !== step) {
      setSkipped((prev) => new Set([...prev].filter((id) => id !== target)));
      setStep(target);
    }
    applyFail(result);
    scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
  }

  function submit(skippedSteps: ReadonlySet<OnboardingStepId> = skipped) {
    const formData = new FormData(formRef.current!);
    for (const id of skippedSteps) dropStepFields(formData, fieldsetRefs.current[id] ?? null);
    clearAll();
    const clientParsed = parseOnboardingInput(onboardingRawFromFormData(formData));
    if (!clientParsed.ok) {
      showErrorsFrom(clientParsed);
      return;
    }
    startTransition(async () => {
      try {
        const result = await completeOnboarding(formData);
        if (result && !result.ok) showErrorsFrom(result);
      } catch (err) {
        const { isRedirectError } = await import(
          "next/dist/client/components/redirect-error"
        );
        if (isRedirectError(err)) throw err;
        applyActionResult({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not finish setup. Try again.",
        });
      }
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    // Not a form action: React 19 would reset the fields (see preventResetSubmit).
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    // Enter in a field moves on a step; only the create buttons finish.
    if (isLastStep || submitter?.hasAttribute("data-finish")) submit();
    else next();
  }

  const createLabel = pending
    ? "Creating…"
    : planChoice.plan === "trial"
      ? "Create account"
      : "Continue and start free trial";

  const stepProps = (id: OnboardingStepId) => ({
    ref: (el: HTMLFieldSetElement | null) => {
      fieldsetRefs.current[id] = el;
    },
    hidden: step !== id,
    "aria-labelledby": "onboarding-step-title",
    className: "min-w-0 space-y-6",
  });

  return (
    <form
      ref={formRef}
      noValidate
      className="mx-auto max-w-xl space-y-6"
      onSubmit={onSubmit}
    >
      <input type="hidden" name="entityType" value={entityType} />
      <div>
        {stepIndex === 0 ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-sm text-muted underline-offset-2 hover:underline"
            onClick={() => {
              setEntityType(null);
              setFound(null);
              setYearEndMonth("3");
              setChangingYearEnd(false);
              setStep("essentials");
              setSkipped(new Set());
              setVat(null);
              clearAll();
            }}
            disabled={pending}
          >
            <ArrowLeft className="size-4 shrink-0" aria-hidden />
            Change business type
          </button>
        ) : null}
        <p className="mt-2 text-sm text-muted">
          {isLtd ? "Limited company" : "Sole trader"} · Plan:{" "}
          <span className="font-medium text-foreground">
            {signupPlanLabel(planChoice)}
          </span>
        </p>
        <p className="mt-4 text-sm font-medium text-muted">
          Step {stepIndex + 1} of {steps.length}
        </p>
        <div className="mt-1 flex gap-1" aria-hidden="true">
          {steps.map((id, i) => (
            <span
              key={id}
              className={cn("h-1.5 flex-1 rounded-full", i <= stepIndex ? "bg-brand" : "bg-wash")}
            />
          ))}
        </div>
        <h1
          id="onboarding-step-title"
          ref={stepHeadingRef}
          tabIndex={-1}
          className="mt-4 font-display text-2xl font-semibold outline-none"
        >
          {STEP_TITLES[step]}
        </h1>
        <p className="mt-2 text-muted">
          {step === "essentials"
            ? `${isLtd ? "Your details and your company as registered at Companies House." : "Your details and trading name."} This is all Alfa needs to get going; the next steps are optional.${planChoice.plan !== "trial" ? " At the end you will add a card on Stripe. You get 30 days free before the first charge." : ""}`
            : step === "tax"
              ? "Optional. Alfa uses these for your Self Assessment and Making Tax Digital. Skip this step if you don't have them to hand."
              : step === "about"
                ? "Optional. A few everyday questions, and Alfa sets up the accounting side from your answers."
                : "Optional. Your answers decide which pages show in your menu, so you only see what you use. Change them any time in Settings → Menu and view."}
        </p>
      </div>

      <fieldset {...stepProps("essentials")}>
        <div>
          <Label htmlFor="userName" required>
            Your name
          </Label>
          <Input
            id="userName"
            name="userName"
            required
            defaultValue={defaultName ?? ""}
            disabled={pending}
            autoComplete="name"
            aria-invalid={Boolean(fieldErrors.userName)}
            aria-describedby={fieldErrors.userName ? "userName-error" : undefined}
            onChange={() => clearField("userName")}
          />
          <FieldError id="userName-error">{fieldErrors.userName}</FieldError>
        </div>

        <div>
          <Label htmlFor="name" required>
            Trading name
          </Label>
          <Input
            id="name"
            name="name"
            required
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? "name-error" : undefined}
            onChange={() => clearField("name")}
          />
          <FieldError id="name-error">{fieldErrors.name}</FieldError>
        </div>

        <div>
          <Label htmlFor="legalName" required>
            {isLtd ? "Legal name" : "Your full legal name"}
          </Label>
          <Input
            id="legalName"
            name="legalName"
            required
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.legalName)}
            aria-describedby={
              fieldErrors.legalName ? "legalName-error" : undefined
            }
            onChange={() => clearField("legalName")}
          />
          <FieldError id="legalName-error">{fieldErrors.legalName}</FieldError>
        </div>

        {isLtd ? (
          <div>
            <Label htmlFor="companyNumber" required>
              Company number
            </Label>
            <div className="flex gap-2">
              <Input
                id="companyNumber"
                name="companyNumber"
                required
                disabled={pending}
                aria-invalid={Boolean(fieldErrors.companyNumber)}
                aria-describedby={
                  fieldErrors.companyNumber ? "companyNumber-error" : undefined
                }
                onChange={() => {
                  clearField("companyNumber");
                  // Details from an earlier lookup belong to the old number.
                  setFound(null);
                  setLookupError(null);
                }}
                onKeyDown={(e) => {
                  if (companiesHouseEnabled && e.key === "Enter") {
                    e.preventDefault();
                    lookUpCompany();
                  }
                }}
              />
              {companiesHouseEnabled ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="shrink-0"
                  disabled={pending || lookingUp}
                  onClick={lookUpCompany}
                >
                  <Search className="h-4 w-4" />
                  {lookingUp ? "Looking up…" : "Look up"}
                </Button>
              ) : null}
            </div>
            <FieldError id="companyNumber-error">
              {fieldErrors.companyNumber ?? lookupError}
            </FieldError>
            {companiesHouseEnabled && !found && !lookupError ? (
              <p className="mt-1 text-sm text-muted">
                Look up your company to fill in the details from Companies House.
              </p>
            ) : null}
            {found ? (
              <div className="mt-2 rounded-xl bg-wash px-3 py-2 text-sm" role="status">
                <p>
                  Filled in from Companies House: <strong>{found.companyName}</strong>
                  {found.status && found.status !== "active" ? ` (${found.status})` : ""}.
                </p>
                {found.directors.length ? (
                  <p className="text-muted">Directors: {found.directors.join(", ")}</p>
                ) : null}
                <input type="hidden" name="incorporatedOn" value={found.incorporatedOn ?? ""} />
                <input type="hidden" name="accountsDue" value={found.accountsDue ?? ""} />
                <input
                  type="hidden"
                  name="confirmationStatementDue"
                  value={found.confirmationStatementDue ?? ""}
                />
                <input type="hidden" name="directorNames" value={found.directors.join("\n")} />
              </div>
            ) : null}
          </div>
        ) : null}

        {isLtd && found?.registeredOffice ? (
          <input type="hidden" name="addressLines" value={found.registeredOffice} />
        ) : null}

        {isLtd ? (
          found?.yearEndMonth && !changingYearEnd ? (
            <div className="text-sm">
              <input type="hidden" name="financialYearEndMonth" value={yearEndMonth} />
              <p>
                Your financial year ends in{" "}
                <strong>{MONTHS[Number(yearEndMonth) - 1]}</strong>, from Companies House.{" "}
                <button
                  type="button"
                  className="underline underline-offset-2"
                  disabled={pending}
                  onClick={() => setChangingYearEnd(true)}
                >
                  Change
                </button>
              </p>
            </div>
          ) : (
            <div>
              <Label htmlFor="financialYearEndMonth" required>
                Financial year end
              </Label>
              <select
                id="financialYearEndMonth"
                name="financialYearEndMonth"
                value={yearEndMonth}
                disabled={pending}
                className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm"
                aria-invalid={Boolean(fieldErrors.financialYearEndMonth)}
                aria-describedby="financialYearEndMonth-hint"
                onChange={(e) => {
                  setYearEndMonth(e.target.value);
                  clearField("financialYearEndMonth");
                }}
              >
                {MONTHS.map((label, i) => (
                  <option key={label} value={i + 1}>
                    {label}
                  </option>
                ))}
              </select>
              <p id="financialYearEndMonth-hint" className="mt-1 text-xs text-muted">
                The month your company&apos;s accounts are made up to. It&apos;s on your company&apos;s
                page at Companies House{companiesHouseEnabled ? ", and Look up fills it in" : ""}.
              </p>
              <FieldError id="financialYearEndMonth-error">
                {fieldErrors.financialYearEndMonth}
              </FieldError>
            </div>
          )
        ) : (
          <p className="text-sm text-muted">
            Your year runs from 6 April to 5 April, the same as the tax year. You can change this in
            Settings if you need to.
          </p>
        )}

        <VatQuestion
          value={vat}
          onChange={setVat}
          disabled={pending}
          errors={fieldErrors}
          onClearError={clearField}
        />

        <p className="text-sm text-muted">
          Your logo, address and bank details for invoices can wait. They&apos;re on Getting
          started, in your menu, for later.
        </p>
      </fieldset>

      {isLtd ? null : (
        <fieldset {...stepProps("tax")}>
          <div>
            <Label htmlFor="utr">UTR (optional)</Label>
            <Input
              id="utr"
              name="utr"
              disabled={pending}
              aria-invalid={Boolean(fieldErrors.utr)}
              aria-describedby={fieldErrors.utr ? "utr-error" : "utr-hint"}
              onChange={() => clearField("utr")}
            />
            <p id="utr-hint" className="mt-1 text-xs text-muted">
              Your 10-digit Unique Taxpayer Reference, on letters from HMRC about Self Assessment.
            </p>
            <FieldError id="utr-error">{fieldErrors.utr}</FieldError>
          </div>
          <div>
            <Label htmlFor="mtdIncome">
              Income from self-employment and property in the {taxYearWords(mtdYear)} tax year, before expenses
              (optional)
            </Label>
            <Input
              id="mtdIncome"
              name="mtdIncome"
              inputMode="decimal"
              placeholder="£"
              disabled={pending}
              aria-invalid={Boolean(fieldErrors.mtdIncome)}
              aria-describedby={fieldErrors.mtdIncome ? "mtdIncome-error" : "mtdIncome-hint"}
              onChange={() => clearField("mtdIncome")}
            />
            <p id="mtdIncome-hint" className="mt-1 text-xs text-muted">
              {mtdRule
                ? `Over ${formatGBP(mtdRule.thresholdPence)} means you send HMRC quarterly updates through Making Tax Digital from ${formatIsoDateLong(mtdRule.startsOn)}. Alfa adds the dates to Deadlines.`
                : "Alfa uses this to tell you whether Making Tax Digital for Income Tax applies to you."}
            </p>
            <FieldError id="mtdIncome-error">{fieldErrors.mtdIncome}</FieldError>
          </div>
        </fieldset>
      )}

      <fieldset {...stepProps("about")}>
        <div>
          <Label htmlFor="email">Contact email (optional)</Label>
          <Input
            id="email"
            name="email"
            type="email"
            defaultValue={defaultEmail ?? ""}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? "email-error" : undefined}
            onChange={() => clearField("email")}
          />
          <FieldError id="email-error">{fieldErrors.email}</FieldError>
        </div>
        <BusinessQuestions
          disabled={pending}
          errors={fieldErrors}
          onClearError={clearField}
          vatRegistered={vat === "yes"}
        />
      </fieldset>

      <fieldset {...stepProps("work")}>
        <fieldset
          aria-describedby="onboarding-easier-hint"
          className="rounded-xl border border-border bg-surface px-4 py-3"
        >
          {/* float keeps the legend inside the bordered box */}
          <legend className="float-left w-full text-sm font-medium text-foreground">
            Are you new to bookkeeping, or would you like Alfa kept simple?
          </legend>
          <p id="onboarding-easier-hint" className="clear-left pt-0.5 text-xs text-muted">
            Turns on Simple view and everyday words, and answers No to the questions below so
            your menu starts with the essentials. Say Yes to any you need. Change it any time in
            Settings → Menu and view.
          </p>
          <div className="mt-2 flex gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="easier"
                value="yes"
                disabled={pending}
                checked={easier}
                onChange={() => chooseEasier(true)}
              />
              Yes
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="easier"
                value="no"
                disabled={pending}
                checked={!easier}
                onChange={() => chooseEasier(false)}
              />
              No
            </label>
          </div>
        </fieldset>
        <MenuQuestions
          bundles={bundlesFor(entityType)}
          disabled={pending}
          idPrefix="onboarding-menu"
          answers={menuAnswers}
          onAnswer={(bundleId, yes) =>
            setMenuAnswers((prev) => ({ ...prev, [bundleId]: yes }))
          }
        />
      </fieldset>

      <FormStickyActions error={error}>
        {stepIndex > 0 ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={back}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back
          </Button>
        ) : null}
        {step !== "essentials" ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={skip}>
            Skip this step
          </Button>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {stepIndex > 0 && !isLastStep ? (
            <button
              type="submit"
              data-finish
              disabled={pending}
              className="text-sm font-medium text-navy underline underline-offset-2 hover:no-underline disabled:opacity-50"
            >
              {pending ? "Creating…" : "Finish and create account"}
            </button>
          ) : null}
          {isLastStep ? (
            <Button type="submit" disabled={pending}>
              {createLabel}
            </Button>
          ) : (
            <Button type="submit" disabled={pending}>
              Next
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Button>
          )}
        </div>
      </FormStickyActions>
    </form>
  );
}
