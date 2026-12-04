"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { updateMenuFeatures } from "@/actions/menu";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";
import { preventResetSubmit } from "@/components/ui/prevent-reset-submit";
import { toast } from "@/components/ui/toast-store";
import { useFieldErrors } from "@/components/ui/use-field-errors";
import { MenuQuestions } from "@/components/menu/menu-questions";
import {
  featuresFromAnswers,
  type MenuBundle,
  type MenuFeature,
} from "@/lib/menu/features";
import { Callout } from "@/components/ui/callout";
import type { UiPrefs } from "@/lib/ui-prefs";
import { Card, cardClasses } from "@/components/ui/card";

export interface MenuOption {
  feature: MenuFeature;
  label: string;
}

function BundleCheckbox({
  bundle,
  options,
  enabled,
  disabled,
  onToggle,
}: {
  bundle: MenuBundle;
  options: MenuOption[];
  enabled: Set<MenuFeature>;
  disabled: boolean;
  onToggle: (features: MenuFeature[], on: boolean) => void;
}) {
  const onCount = options.filter((o) => enabled.has(o.feature)).length;
  const all = onCount === options.length;
  const some = onCount > 0 && !all;
  const headingId = `bundle-${bundle.id}`;

  return (
    <fieldset
      aria-labelledby={headingId}
      className={cardClasses()}
    >
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = some;
          }}
          disabled={disabled}
          onChange={() =>
            onToggle(
              options.map((o) => o.feature),
              !all,
            )
          }
          className="mt-1"
        />
        <span>
          <span id={headingId} className="block font-medium text-foreground">
            {bundle.label}
          </span>
          <span className="block text-xs text-muted">
            {some ? `${onCount} of ${options.length} shown. ` : null}
            {bundle.hint}
          </span>
        </span>
      </label>
      {options.length > 1 ? (
        <ul className="mt-3 space-y-2 border-l border-border pl-4 ml-1.5">
          {options.map((option) => (
            <li key={option.feature}>
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  name="feature"
                  value={option.feature}
                  checked={enabled.has(option.feature)}
                  disabled={disabled}
                  onChange={(e) => onToggle([option.feature], e.target.checked)}
                />
                {option.label}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        // Single-item bundle: the bundle checkbox is the item.
        enabled.has(options[0]!.feature) ? (
          <input type="hidden" name="feature" value={options[0]!.feature} />
        ) : null
      )}
    </fieldset>
  );
}

/** One radio option with a line on what it does. */
function Choice({
  name,
  value,
  checked,
  label,
  hint,
  disabled,
  onChange,
}: {
  name: string;
  value: string;
  checked: boolean;
  label: string;
  hint: string;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-start gap-3">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="mt-1"
      />
      <span>
        <span className="block font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

export function MenuSettingsForm({
  bundles,
  options,
  initialEnabled,
  entityType,
  alwaysShown,
  initialView,
  initialLanguage,
}: {
  bundles: MenuBundle[];
  /** Pages that are in the menu whatever is ticked, in menu order. */
  alwaysShown: string[];
  /** Optional items this person can open, in menu order. */
  options: MenuOption[];
  /** Null when they have never chosen (everything shows). */
  initialEnabled: MenuFeature[] | null;
  entityType: string;
  /** Saved settings; anything missing or unknown shows as Full and accounting terms. */
  initialView?: UiPrefs["view"] | null;
  initialLanguage?: UiPrefs["language"] | null;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const { error, clearAll, applyActionResult } = useFieldErrors();
  const [enabled, setEnabled] = useState<Set<MenuFeature>>(
    () => new Set(initialEnabled ?? options.map((o) => o.feature)),
  );
  // Each group always has one choice selected: Simple and everyday words only
  // when saved as such, otherwise the defaults.
  const [view, setView] = useState<UiPrefs["view"]>(
    initialView === "simple" ? "simple" : "full",
  );
  const [language, setLanguage] = useState<UiPrefs["language"]>(
    initialLanguage === "plain" ? "plain" : "standard",
  );
  // What was ticked before choosing Simple, so choosing Full again puts it back.
  const [beforeSimple, setBeforeSimple] = useState<Set<MenuFeature> | null>(null);
  const [showQuestions, setShowQuestions] = useState(false);
  const [answers, setAnswers] = useState<Record<string, boolean>>({});

  const optionsByFeature = new Map(options.map((o) => [o.feature, o]));
  const groups = bundles
    .map((bundle) => ({
      bundle,
      options: bundle.features
        .map((f) => optionsByFeature.get(f))
        .filter((o): o is MenuOption => Boolean(o)),
    }))
    .filter((g) => g.options.length > 0);

  function toggle(features: MenuFeature[], on: boolean) {
    setEnabled((current) => {
      const next = new Set(current);
      for (const f of features) {
        if (on) next.add(f);
        else next.delete(f);
      }
      return next;
    });
  }

  /** Simple cuts the menu to the essentials; people can tick pages back. */
  function chooseView(next: UiPrefs["view"]) {
    if (next === view) return;
    setView(next);
    if (next === "simple") {
      setBeforeSimple(enabled);
      setEnabled(new Set());
    } else {
      setEnabled(beforeSimple ?? new Set(options.map((o) => o.feature)));
      setBeforeSimple(null);
    }
  }

  function applyAnswers() {
    const available = new Set(options.map((o) => o.feature));
    setEnabled(
      new Set(featuresFromAnswers(answers, entityType).filter((f) => available.has(f))),
    );
    setShowQuestions(false);
  }

  function onSubmit(formData: FormData) {
    clearAll();
    startTransition(async () => {
      const result = await updateMenuFeatures(formData);
      if (!applyActionResult(result)) return;
      toast("Saved.");
      router.refresh();
    });
  }

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={preventResetSubmit(onSubmit)}
      className="max-w-2xl space-y-6"
    >
      <section aria-labelledby="view-heading" className="space-y-3">
        <h2 id="view-heading" className="font-display text-lg font-semibold">
          How Alfa looks
        </h2>
        <fieldset className={cardClasses()}>
          <legend className="float-left mb-3 w-full font-medium text-foreground">
            How much to show
          </legend>
          <div className="clear-left space-y-3">
            <Choice
              name="view"
              value="simple"
              checked={view === "simple"}
              label="Simple"
              hint="Just the essentials: a shorter menu, and no charts or extra columns. You can still add pages to your menu below."
              disabled={pending}
              onChange={() => chooseView("simple")}
            />
            <Choice
              name="view"
              value="full"
              checked={view === "full"}
              label="Full"
              hint="Charts, every column, and all the pages ticked below."
              disabled={pending}
              onChange={() => chooseView("full")}
            />
          </div>
        </fieldset>
        <p aria-live="polite" className="text-sm text-muted">
          {beforeSimple
            ? "Your menu below is now just the essentials. Tick any pages you'd like to keep, then save."
            : null}
        </p>
        <fieldset className={cardClasses()}>
          <legend className="float-left mb-3 w-full font-medium text-foreground">Words</legend>
          <div className="clear-left space-y-3">
            <Choice
              name="language"
              value="plain"
              checked={language === "plain"}
              label="Everyday words"
              hint="Says things like Money owed to you instead of Receivables. Hover over a dotted word to see the accounting term."
              disabled={pending}
              onChange={() => setLanguage("plain")}
            />
            <Choice
              name="language"
              value="standard"
              checked={language === "standard"}
              label="Accounting terms"
              hint="The words your accountant and HMRC use."
              disabled={pending}
              onChange={() => setLanguage("standard")}
            />
          </div>
        </fieldset>
      </section>

      <section aria-labelledby="menu-heading" className="space-y-6">
        <div>
          <h2 id="menu-heading" className="font-display text-lg font-semibold">
            Your menu
          </h2>
          <p className="mt-1 text-sm text-muted">
            Choose which pages show in your sidebar. Hidden pages still work and can be found with
            search (⌘K).
          </p>
        </div>

        {initialEnabled === null ? (
          <Callout>
            You are seeing every page. Untick anything you don&apos;t use to keep
            your menu short.
          </Callout>
        ) : null}

        <Card>
          {showQuestions ? (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold">
                  A few questions about your business
                </h2>
                <p className="mt-1 text-sm text-muted">
                  Your answers tick the right boxes below. Nothing is saved until
                  you choose Save.
                </p>
              </div>
              <MenuQuestions
                bundles={bundles}
                answers={answers}
                onAnswer={(id, yes) => setAnswers((a) => ({ ...a, [id]: yes }))}
                disabled={pending}
                idPrefix="menu-settings"
              />
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={applyAnswers} disabled={pending}>
                  Use these answers
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setShowQuestions(false)}
                  disabled={pending}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted">
                Not sure what you need? Answer a few yes/no questions instead.
              </p>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowQuestions(true)}
                disabled={pending}
              >
                Answer questions
              </Button>
            </div>
          )}
        </Card>

        <div className="space-y-3">
          <div className={cardClasses()}>
            <p className="font-medium text-foreground">Always in your menu</p>
            <p className="mt-1 text-sm text-muted">{alwaysShown.join(", ")}</p>
          </div>
          {groups.map(({ bundle, options: bundleOptions }) => (
            <BundleCheckbox
              key={bundle.id}
              bundle={bundle}
              options={bundleOptions}
              enabled={enabled}
              disabled={pending}
              onToggle={toggle}
            />
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setEnabled(new Set(options.map((o) => o.feature)))}
          >
            Tick every page
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setEnabled(new Set())}
          >
            Essentials only
          </Button>
        </div>
        <p className="-mt-4 text-xs text-muted">
          Essentials only unticks every optional page, leaving just the pages that are always in
          your menu.
        </p>
      </section>

      <FieldError>{error}</FieldError>
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
