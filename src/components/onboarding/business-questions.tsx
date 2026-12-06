"use client";

import { useState } from "react";
import { FieldError, Input, Label } from "@/components/ui/form";
import {
  CLIENT_KINDS,
  PAID_BY,
  YEARLY_INCOME,
  vatThresholdNote,
  type YearlyIncome,
} from "@/lib/onboarding/business";

const SELECT_CLASS = "w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm";

/**
 * "About your business": everyday questions Alfa turns into settings.
 * Posts businessDoes, clientKind, paidBy, yearlyIncome, vatRegistered and,
 * when registered, vatNumber.
 */
export function BusinessQuestions({
  disabled,
  errors,
  onClearError,
}: {
  disabled: boolean;
  errors: Record<string, string | undefined>;
  onClearError: (name: string) => void;
}) {
  const [yearlyIncome, setYearlyIncome] = useState<YearlyIncome | null>(null);
  const [vat, setVat] = useState<"yes" | "no" | null>(null);
  const note = vatThresholdNote(yearlyIncome, vat === "yes");

  return (
    <div className="space-y-4 rounded-xl border border-border bg-surface/50 p-4">
      <div>
        <h2 className="font-display text-base font-semibold">About your business</h2>
        <p className="mt-1 text-sm text-muted">
          A few everyday questions. Alfa sets up the accounting side from your answers.
        </p>
      </div>

      <div>
        <Label htmlFor="businessDoes">What does your business do? (optional)</Label>
        <Input
          id="businessDoes"
          name="businessDoes"
          placeholder="For example, web design or plumbing"
          maxLength={200}
          disabled={disabled}
          aria-invalid={Boolean(errors.businessDoes)}
          aria-describedby={errors.businessDoes ? "businessDoes-error" : undefined}
          onChange={() => onClearError("businessDoes")}
        />
        <FieldError id="businessDoes-error">{errors.businessDoes}</FieldError>
      </div>

      <div>
        <Label htmlFor="clientKind">Who are your customers? (optional)</Label>
        <select id="clientKind" name="clientKind" defaultValue="" disabled={disabled} className={SELECT_CLASS}>
          <option value="">Choose one</option>
          {CLIENT_KINDS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <Label htmlFor="paidBy">How do they usually pay you? (optional)</Label>
        <select id="paidBy" name="paidBy" defaultValue="" disabled={disabled} className={SELECT_CLASS}>
          <option value="">Choose one</option>
          {PAID_BY.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <Label htmlFor="yearlyIncome">Roughly how much comes in a year? (optional)</Label>
        <select
          id="yearlyIncome"
          name="yearlyIncome"
          defaultValue=""
          disabled={disabled}
          className={SELECT_CLASS}
          aria-describedby="yearlyIncome-hint"
          onChange={(e) => setYearlyIncome((e.target.value || null) as YearlyIncome | null)}
        >
          <option value="">Choose one</option>
          {YEARLY_INCOME.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <p id="yearlyIncome-hint" className="mt-1 text-xs text-muted">
          Before costs. A guess is fine.
        </p>
      </div>

      <fieldset
        aria-describedby={errors.vatRegistered ? "vatRegistered-error" : undefined}
        className="rounded-xl border border-border bg-surface px-4 py-3"
      >
        {/* float keeps the legend inside the bordered box */}
        <legend className="float-left w-full text-sm font-medium text-foreground">
          Is the business registered for VAT?
        </legend>
        <div className="clear-left mt-2 flex gap-6 pt-0.5 text-sm">
          {(["yes", "no"] as const).map((option) => (
            <label key={option} className="flex items-center gap-2">
              <input
                type="radio"
                name="vatRegistered"
                value={option}
                disabled={disabled}
                checked={vat === option}
                onChange={() => {
                  setVat(option);
                  onClearError("vatRegistered");
                  onClearError("vatNumber");
                }}
              />
              {option === "yes" ? "Yes" : "No"}
            </label>
          ))}
        </div>
        <FieldError id="vatRegistered-error">{errors.vatRegistered}</FieldError>
        {vat === "yes" ? (
          <div className="mt-3">
            <Label htmlFor="vatNumber" required>
              VAT number
            </Label>
            <Input
              id="vatNumber"
              name="vatNumber"
              placeholder="GB123456789"
              disabled={disabled}
              aria-invalid={Boolean(errors.vatNumber)}
              aria-describedby={errors.vatNumber ? "vatNumber-error" : undefined}
              onChange={() => onClearError("vatNumber")}
            />
            <FieldError id="vatNumber-error">{errors.vatNumber}</FieldError>
          </div>
        ) : null}
      </fieldset>

      {note ? (
        <p role="status" className="rounded-xl bg-wash px-3 py-2 text-sm">
          {note}
        </p>
      ) : null}
    </div>
  );
}
