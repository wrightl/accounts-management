"use client";

import { FieldError, Input, Label } from "@/components/ui/form";

/**
 * "Is the business registered for VAT?", and the VAT number when it is.
 * Required, so it is on the first step of sign-up. Posts vatRegistered and,
 * when registered, vatNumber.
 */
export function VatQuestion({
  value,
  onChange,
  disabled,
  errors,
  onClearError,
}: {
  value: "yes" | "no" | null;
  onChange: (value: "yes" | "no") => void;
  disabled: boolean;
  errors: Record<string, string | undefined>;
  onClearError: (name: string) => void;
}) {
  return (
    <fieldset
      aria-describedby={errors.vatRegistered ? "vatRegistered-error" : undefined}
      className="rounded-xl border border-border bg-surface px-4 py-3"
    >
      {/* float keeps the legend inside the bordered box */}
      <legend className="float-left w-full text-sm font-medium text-foreground">
        Is the business registered for VAT?
        <span className="ml-0.5 text-destructive" aria-hidden="true">
          *
        </span>
        <span className="sr-only"> (required)</span>
      </legend>
      <div className="clear-left mt-2 flex gap-6 pt-0.5 text-sm">
        {(["yes", "no"] as const).map((option) => (
          <label key={option} className="flex items-center gap-2">
            <input
              type="radio"
              name="vatRegistered"
              value={option}
              disabled={disabled}
              checked={value === option}
              onChange={() => {
                onChange(option);
                onClearError("vatRegistered");
                onClearError("vatNumber");
              }}
            />
            {option === "yes" ? "Yes" : "No"}
          </label>
        ))}
      </div>
      <FieldError id="vatRegistered-error">{errors.vatRegistered}</FieldError>
      {value === "yes" ? (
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
  );
}
