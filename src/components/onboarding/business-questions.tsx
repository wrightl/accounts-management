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
 * Posts businessDoes, clientKind, paidBy and yearlyIncome. The VAT question
 * is separate (VatQuestion), since it is required; its answer decides whether
 * the VAT threshold note shows here.
 */
export function BusinessQuestions({
  disabled,
  errors,
  onClearError,
  vatRegistered,
}: {
  disabled: boolean;
  errors: Record<string, string | undefined>;
  onClearError: (name: string) => void;
  vatRegistered: boolean;
}) {
  const [yearlyIncome, setYearlyIncome] = useState<YearlyIncome | null>(null);
  const note = vatThresholdNote(yearlyIncome, vatRegistered);

  return (
    <div className="space-y-4">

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

      {note ? (
        <p role="status" className="rounded-xl bg-wash px-3 py-2 text-sm">
          {note}
        </p>
      ) : null}
    </div>
  );
}
