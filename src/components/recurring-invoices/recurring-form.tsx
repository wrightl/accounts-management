"use client";

import { ClientSelect } from "@/components/clients/client-select";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { FormStickyActions } from "@/components/ui/form-sticky-actions";
import { scheduleFocusFirstFieldError } from "@/components/ui/focus-first-field-error";
import { preventResetSubmit } from "@/components/ui/prevent-reset-submit";
import { useFieldErrors } from "@/components/ui/use-field-errors";
import { expenseCurrencySymbol, formatMoney, invoiceTotals, poundsToPence } from "@/lib/money";
import { DOCUMENT_CURRENCIES, STERLING } from "@/lib/currency";
import {
  canonicalAnchorMonth,
  describeSchedule,
  scheduledMonthNames,
  type RecurringFrequency,
} from "@/lib/invoices/recurring";
import {
  createRecurringInvoice,
  updateRecurringInvoice,
} from "@/actions/recurring-invoices";
import {
  parseRecurringInvoiceInput,
  recurringInvoiceRawFromFormData,
} from "@/lib/recurring-invoices/schema";
import {
  TaxCodeField,
  choiceFromLineTax,
  lineTaxFromChoice,
  postedLineTax,
  type TaxCodeFieldValue,
} from "@/components/documents/tax-code-field";
import type { TaxCode } from "@/lib/tax-codes";
import { Plus, Trash2 } from "lucide-react";
import { PAGE_WIDTH } from "@/components/ui/page-width";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The three sets of months a quarterly schedule can run in, keyed 1–3. */
const QUARTER_OPTIONS = [1, 2, 3].map((anchor) => ({
  value: String(anchor),
  label: scheduledMonthNames({ frequency: "quarterly", anchorMonth: anchor }).join(", "),
}));

export interface RecurringLineDraft {
  key: string;
  description: string;
  quantity: string;
  unitPricePounds: string;
  /** Percent off the line; blank for no discount. */
  discountPercent: string;
  vatRate: number;
  /** Unset on lines saved before tax codes; the rate then implies it. */
  taxCode?: TaxCode;
}

function newLine(defaultVatRate: number): RecurringLineDraft {
  return {
    key: crypto.randomUUID(),
    description: "",
    quantity: "1",
    unitPricePounds: "",
    discountPercent: "",
    vatRate: defaultVatRate,
  };
}

export function RecurringInvoiceForm({
  mode,
  clients,
  template,
  initialLines,
  vatRegistered = false,
  defaultVatRate = 0,
  defaultAnchorMonth = 1,
}: {
  mode: "create" | "edit";
  clients: {
    id: string;
    name: string;
    companyName?: string | null;
    defaultCurrency?: string | null;
  }[];
  template?: {
    id: string;
    name: string;
    clientId: string;
    notes: string | null;
    currency: string;
    dayOfMonth: number;
    frequency: RecurringFrequency;
    anchorMonth: number | null;
    onGenerate: "draft" | "send";
    endsOn: string | null;
    maxOccurrences: number | null;
    enabled: boolean;
  };
  initialLines?: RecurringLineDraft[];
  vatRegistered?: boolean;
  defaultVatRate?: number;
  /** Month a new quarterly or yearly schedule starts in, until the person picks one. */
  defaultAnchorMonth?: number;
}) {
  const router = useRouter();
  const {
    fieldErrors,
    error,
    clearAll,
    clearField,
    applyFail,
    applyActionResult,
  } = useFieldErrors();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const lineDefault = vatRegistered ? defaultVatRate : 0;
  const [lines, setLines] = useState<RecurringLineDraft[]>(
    initialLines && initialLines.length > 0
      ? initialLines.map((l) => ({
          ...l,
          ...postedLineTax(l, vatRegistered),
        }))
      : // A fixed key: keys feed DOM ids, and a random one fails hydration.
        [{ ...newLine(lineDefault), key: "initial-0" }],
  );
  const [onGenerate, setOnGenerate] = useState<"draft" | "send">(
    template?.onGenerate ?? "draft",
  );
  const [enabled, setEnabled] = useState(template?.enabled ?? true);
  // Follows the client's default until picked by hand.
  const [currency, setCurrency] = useState(template?.currency ?? STERLING);
  const [frequency, setFrequency] = useState<RecurringFrequency>(template?.frequency ?? "monthly");
  const [anchorMonth, setAnchorMonth] = useState(String(template?.anchorMonth ?? defaultAnchorMonth));
  const [dayOfMonth, setDayOfMonth] = useState(String(template?.dayOfMonth ?? 1));
  const scheduleDay = Number(dayOfMonth);
  const schedulePreview =
    Number.isInteger(scheduleDay) && scheduleDay >= 1 && scheduleDay <= 28
      ? `${describeSchedule(scheduleDay, { frequency, anchorMonth: Number(anchorMonth) })}.`
      : "Day must be between 1 and 28.";
  const [currencyTouched, setCurrencyTouched] = useState(Boolean(template));

  const totals = useMemo(() => {
    try {
      return invoiceTotals(
        lines
          .filter((l) => l.description.trim() && l.unitPricePounds.trim())
          .map((l) => ({
            quantity: Number(l.quantity) || 0,
            unitPricePence: poundsToPence(l.unitPricePounds || "0"),
            discountPercent: Number(l.discountPercent) || 0,
            ...postedLineTax(l, vatRegistered),
          })),
      );
    } catch {
      return { netPence: 0, vatPence: 0, grossPence: 0 };
    }
  }, [lines, vatRegistered]);

  function setLineVat(index: number, value: TaxCodeFieldValue) {
    setLines((prev) =>
      prev.map((l, i) =>
        i === index ? { ...l, ...lineTaxFromChoice(value) } : l,
      ),
    );
  }

  function clearLineField(index: number, field: string) {
    clearField(`lines.${index}.${field}`);
  }

  function onSubmit(formData: FormData) {
    clearAll();
    formData.set(
      "linesJson",
      JSON.stringify(
        lines.map((l) => ({
          description: l.description,
          quantity: Number(l.quantity),
          unitPricePounds: l.unitPricePounds,
          discountPercent:
            l.discountPercent.trim() === "" ? 0 : Number(l.discountPercent),
          ...postedLineTax(l, vatRegistered),
        })),
      ),
    );
    formData.set("onGenerate", onGenerate);
    formData.set("enabled", enabled ? "true" : "false");
    const clientParsed = parseRecurringInvoiceInput(
      recurringInvoiceRawFromFormData(formData),
    );
    if (!clientParsed.ok) {
      applyFail(clientParsed);
      scheduleFocusFirstFieldError(formRef.current, clientParsed.fieldErrors);
      return;
    }
    startTransition(async () => {
      const result =
        mode === "create"
          ? await createRecurringInvoice(formData)
          : await updateRecurringInvoice(template!.id, formData);
      if (applyActionResult(result) && result.ok) {
        router.push(`/recurring-invoices/${result.id}`);
        router.refresh();
      } else if (!result.ok) {
        scheduleFocusFirstFieldError(formRef.current, result.fieldErrors);
      }
    });
  }

  return (
    <form ref={formRef} noValidate onSubmit={preventResetSubmit(onSubmit)} className={`${PAGE_WIDTH.editor} space-y-6`}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="name" required>
            Name
          </Label>
          <Input
            id="name"
            name="name"
            maxLength={200}
            placeholder="e.g. Acme monthly retainer"
            defaultValue={template?.name ?? ""}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? "name-error" : undefined}
            onChange={() => clearField("name")}
          />
          <FieldError id="name-error">{fieldErrors.name}</FieldError>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="clientId" required>
            Client
          </Label>
          <ClientSelect
            id="clientId"
            name="clientId"
            clients={clients}
            defaultValue={template?.clientId ?? ""}
            placeholder="Select a client…"
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.clientId)}
            aria-describedby={fieldErrors.clientId ? "clientId-error" : undefined}
            onChange={(id, created) => {
              clearField("clientId");
              if (!currencyTouched) {
                setCurrency(
                  (created ?? clients.find((c) => c.id === id))?.defaultCurrency ?? STERLING,
                );
              }
            }}
          />
          <FieldError id="clientId-error">{fieldErrors.clientId}</FieldError>
        </div>
        <div>
          <Label htmlFor="currency">Currency</Label>
          <Select
            id="currency"
            name="currency"
            value={currency}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.currency)}
            aria-describedby={
              [fieldErrors.currency ? "currency-error" : null, currency !== STERLING ? "currency-hint" : null]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onChange={(e) => {
              clearField("currency");
              setCurrencyTouched(true);
              setCurrency(e.target.value);
            }}
          >
            {DOCUMENT_CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </Select>
          <FieldError id="currency-error">{fieldErrors.currency}</FieldError>
          {currency !== STERLING ? (
            <p id="currency-hint" className="mt-1 text-xs text-muted">
              Each invoice is converted at the Bank of England rate on the day it&apos;s generated.
            </p>
          ) : null}
        </div>
        <div>
          <Label htmlFor="frequency" required>
            Repeats
          </Label>
          <Select
            id="frequency"
            name="frequency"
            value={frequency}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.frequency)}
            aria-describedby={fieldErrors.frequency ? "frequency-error" : undefined}
            onChange={(e) => {
              clearField("frequency");
              clearField("anchorMonth");
              setFrequency(e.target.value as RecurringFrequency);
            }}
          >
            <option value="monthly">Every month</option>
            <option value="quarterly">Every 3 months</option>
            <option value="yearly">Every year</option>
          </Select>
          <FieldError id="frequency-error">{fieldErrors.frequency}</FieldError>
        </div>
        {frequency !== "monthly" ? (
          <div>
            <Label htmlFor="anchorMonth" required>
              {frequency === "yearly" ? "Month" : "Runs in"}
            </Label>
            <Select
              id="anchorMonth"
              name="anchorMonth"
              value={
                frequency === "quarterly"
                  ? String(canonicalAnchorMonth("quarterly", Number(anchorMonth)))
                  : anchorMonth
              }
              disabled={pending}
              aria-invalid={Boolean(fieldErrors.anchorMonth)}
              aria-describedby={
                [fieldErrors.anchorMonth ? "anchorMonth-error" : null, "schedule-preview"]
                  .filter(Boolean)
                  .join(" ")
              }
              onChange={(e) => {
                clearField("anchorMonth");
                setAnchorMonth(e.target.value);
              }}
            >
              {frequency === "quarterly"
                ? QUARTER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))
                : MONTHS.map((name, i) => (
                    <option key={name} value={String(i + 1)}>
                      {name}
                    </option>
                  ))}
            </Select>
            <FieldError id="anchorMonth-error">{fieldErrors.anchorMonth}</FieldError>
          </div>
        ) : null}
        <div>
          <Label htmlFor="dayOfMonth" required>
            Day of month
          </Label>
          <Input
            id="dayOfMonth"
            name="dayOfMonth"
            type="number"
            min={1}
            max={28}
            value={dayOfMonth}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.dayOfMonth)}
            aria-describedby={
              [fieldErrors.dayOfMonth ? "dayOfMonth-error" : null, "schedule-preview"]
                .filter(Boolean)
                .join(" ")
            }
            onChange={(e) => {
              clearField("dayOfMonth");
              setDayOfMonth(e.target.value);
            }}
          />
          <FieldError id="dayOfMonth-error">{fieldErrors.dayOfMonth}</FieldError>
          <p id="schedule-preview" className="mt-1 text-xs text-muted" aria-live="polite">
            {schedulePreview}
          </p>
        </div>
        <div>
          <Label htmlFor="endsOn">End date (optional)</Label>
          <Input
            id="endsOn"
            name="endsOn"
            type="date"
            defaultValue={template?.endsOn ?? ""}
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.endsOn)}
            aria-describedby={fieldErrors.endsOn ? "endsOn-error" : undefined}
            onChange={() => clearField("endsOn")}
          />
          <FieldError id="endsOn-error">{fieldErrors.endsOn}</FieldError>
        </div>
        <div>
          <Label htmlFor="maxOccurrences">Max invoices (optional)</Label>
          <Input
            id="maxOccurrences"
            name="maxOccurrences"
            type="number"
            min={1}
            max={1200}
            placeholder="Unlimited"
            defaultValue={
              template?.maxOccurrences != null
                ? String(template.maxOccurrences)
                : ""
            }
            disabled={pending}
            aria-invalid={Boolean(fieldErrors.maxOccurrences)}
            aria-describedby={
              fieldErrors.maxOccurrences ? "maxOccurrences-error" : undefined
            }
            onChange={() => clearField("maxOccurrences")}
          />
          <FieldError id="maxOccurrences-error">
            {fieldErrors.maxOccurrences}
          </FieldError>
        </div>
        <div className="space-y-2">
          <Label>When generated</Label>
          <div className="flex flex-col gap-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="onGenerateRadio"
                checked={onGenerate === "draft"}
                disabled={pending}
                onChange={() => setOnGenerate("draft")}
              />
              Leave as draft for review
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="onGenerateRadio"
                checked={onGenerate === "send"}
                disabled={pending}
                onChange={() => setOnGenerate("send")}
              />
              Email to client automatically
            </label>
          </div>
          {onGenerate === "send" ? (
            <p className="text-xs text-muted">
              Falls back to draft if the client has no email or sending fails.
            </p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label>Schedule</Label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              disabled={pending}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Enabled (paused when unchecked)
          </label>
        </div>
      </div>

      <div className="space-y-2">
        <Label required>Line items</Label>
        <FieldError id="lines-error">{fieldErrors.lines}</FieldError>
        <div
          className={`hidden gap-2 text-xs font-medium text-muted sm:grid ${
            vatRegistered
              ? "sm:grid-cols-[1.5rem_1fr_80px_120px_80px_110px_2.5rem]"
              : "sm:grid-cols-[1.5rem_1fr_80px_120px_80px_2.5rem]"
          }`}
        >
          <span aria-hidden="true" />
          <span>Description</span>
          <span>Qty</span>
          <span>
            Unit Cost {expenseCurrencySymbol(currency)}
            {vatRegistered ? " (ex VAT)" : ""}
          </span>
          <span>Disc %</span>
          {vatRegistered ? <span>VAT</span> : null}
          <span className="sr-only">Remove</span>
        </div>
        {lines.map((line, index) => {
          const descKey = `lines.${index}.description`;
          const qtyKey = `lines.${index}.quantity`;
          const priceKey = `lines.${index}.unitPricePounds`;
          const discountKey = `lines.${index}.discountPercent`;
          return (
            <div
              key={line.key}
              className={`grid gap-2 ${
                vatRegistered
                  ? "sm:grid-cols-[1.5rem_1fr_80px_120px_80px_110px_2.5rem]"
                  : "sm:grid-cols-[1.5rem_1fr_80px_120px_80px_2.5rem]"
              }`}
            >
              <span className="text-sm text-muted tabular-nums sm:pt-[9px] sm:text-right">
                {index + 1}.
              </span>
              <div className="min-w-0">
                <Input
                  placeholder="Description"
                  value={line.description}
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors[descKey])}
                  aria-describedby={
                    fieldErrors[descKey] ? `line-${index}-description-error` : undefined
                  }
                  onChange={(e) => {
                    clearLineField(index, "description");
                    setLines((prev) =>
                      prev.map((l, i) =>
                        i === index ? { ...l, description: e.target.value } : l,
                      ),
                    );
                  }}
                />
                <FieldError id={`line-${index}-description-error`}>
                  {fieldErrors[descKey]}
                </FieldError>
              </div>
              <div className="min-w-0">
                <Input
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  placeholder="Qty"
                  value={line.quantity}
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors[qtyKey])}
                  aria-describedby={
                    fieldErrors[qtyKey] ? `line-${index}-quantity-error` : undefined
                  }
                  onChange={(e) => {
                    clearLineField(index, "quantity");
                    setLines((prev) =>
                      prev.map((l, i) =>
                        i === index ? { ...l, quantity: e.target.value } : l,
                      ),
                    );
                  }}
                />
                <FieldError id={`line-${index}-quantity-error`}>
                  {fieldErrors[qtyKey]}
                </FieldError>
              </div>
              <div className="min-w-0">
                <Input
                  placeholder="unit cost"
                  value={line.unitPricePounds}
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors[priceKey])}
                  aria-describedby={
                    fieldErrors[priceKey] ? `line-${index}-unitPrice-error` : undefined
                  }
                  onChange={(e) => {
                    clearLineField(index, "unitPricePounds");
                    setLines((prev) =>
                      prev.map((l, i) =>
                        i === index ? { ...l, unitPricePounds: e.target.value } : l,
                      ),
                    );
                  }}
                />
                <FieldError id={`line-${index}-unitPrice-error`}>
                  {fieldErrors[priceKey]}
                </FieldError>
              </div>
              <div className="min-w-0">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  inputMode="decimal"
                  placeholder="0"
                  aria-label="Discount %"
                  value={line.discountPercent}
                  disabled={pending}
                  aria-invalid={Boolean(fieldErrors[discountKey])}
                  aria-describedby={
                    fieldErrors[discountKey] ? `line-${index}-discount-error` : undefined
                  }
                  onChange={(e) => {
                    clearLineField(index, "discountPercent");
                    setLines((prev) =>
                      prev.map((l, i) =>
                        i === index ? { ...l, discountPercent: e.target.value } : l,
                      ),
                    );
                  }}
                />
                <FieldError id={`line-${index}-discount-error`}>
                  {fieldErrors[discountKey]}
                </FieldError>
              </div>
              {vatRegistered ? (
                <TaxCodeField
                  id={`vat-${line.key}`}
                  label=""
                  compact
                  value={choiceFromLineTax(line)}
                  onChange={(v) => setLineVat(index, v)}
                  disabled={pending}
                />
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="size-9 shrink-0 px-0"
                disabled={pending || lines.length === 1}
                onClick={() =>
                  setLines((prev) => prev.filter((_, i) => i !== index))
                }
                aria-label="Remove line"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          variant="secondary"
          disabled={pending}
          onClick={() => setLines((prev) => [...prev, newLine(lineDefault)])}
        >
          <Plus className="h-4 w-4" />
          Add line
        </Button>
        <div className="space-y-1 text-right">
          {vatRegistered && totals.vatPence > 0 ? (
            <>
              <p className="text-sm text-muted">
                Net {formatMoney(totals.netPence, currency)}
              </p>
              <p className="text-sm text-muted">
                VAT {formatMoney(totals.vatPence, currency)}
              </p>
            </>
          ) : null}
          <p className="font-display text-lg font-semibold">
            Total {formatMoney(totals.grossPence, currency)}
          </p>
        </div>
      </div>

      <div>
        <Label htmlFor="notes">Notes (copied to each invoice)</Label>
        <Textarea
          id="notes"
          name="notes"
          rows={3}
          defaultValue={template?.notes ?? ""}
          disabled={pending}
        />
      </div>

      <FormStickyActions error={error}>
        <Button type="submit" disabled={pending}>
          {pending
            ? "Saving…"
            : mode === "create"
              ? "Create schedule"
              : "Save changes"}
        </Button>
      </FormStickyActions>
    </form>
  );
}
