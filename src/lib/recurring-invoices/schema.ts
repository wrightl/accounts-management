import { z } from "zod";
import {
  documentCurrencySchema,
  lineDiscountPercentSchema,
  lineQuantitySchema,
  lineTaxCodeSchema,
  lineVatRateSchema,
  parseDocumentLinesJson,
} from "@/lib/documents/schema";
import { parseWithFieldErrors } from "@/lib/validation/field-errors";
import { RECURRING_FREQUENCIES, canonicalAnchorMonth } from "@/lib/invoices/recurring";

const recurringLineSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, "Enter a description")
    .max(500, "Description must be 500 characters or fewer"),
  quantity: lineQuantitySchema,
  unitPricePounds: z.string().trim().min(1, "Enter a unit price"),
  taxCode: lineTaxCodeSchema("sales"),
  vatRate: lineVatRateSchema,
  discountPercent: lineDiscountPercentSchema,
});

export const recurringInvoiceSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a name")
      .max(200, "Name must be 200 characters or fewer"),
    clientId: z
      .string()
      .trim()
      .min(1, "Choose a client")
      .uuid("Choose a client"),
    notes: z
      .string()
      .max(5000, "Notes must be 5000 characters or fewer")
      .optional()
      .nullable(),
    dayOfMonth: z.coerce
      .number({ error: "Enter a day of the month" })
      .int()
      .min(1, "Day must be between 1 and 28")
      .max(28, "Day must be between 1 and 28"),
    frequency: z.enum(RECURRING_FREQUENCIES, { error: "Choose how often it repeats" }),
    /** Quarterly and yearly only: a month the schedule runs in. */
    anchorMonth: z
      .union([
        z.coerce
          .number()
          .int()
          .min(1, "Choose a month")
          .max(12, "Choose a month"),
        z.literal(""),
      ])
      .optional(),
    onGenerate: z.enum(["draft", "send"]),
    /** Each invoice is generated in this currency at the rate for its issue date. */
    currency: documentCurrencySchema,
    endsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid end date")
      .optional()
      .or(z.literal("")),
    maxOccurrences: z
      .union([
        z.coerce
          .number()
          .int()
          .min(1, "Max invoices must be between 1 and 1200")
          .max(1200, "Max invoices must be between 1 and 1200"),
        z.literal(""),
        z.nan(),
      ])
      .optional(),
    enabled: z.enum(["true", "false"]).optional(),
    lines: z.array(recurringLineSchema).min(1, "Add at least one line item"),
  })
  .superRefine((value, ctx) => {
    if (value.frequency !== "monthly" && typeof value.anchorMonth !== "number") {
      ctx.addIssue({
        code: "custom",
        path: ["anchorMonth"],
        message:
          value.frequency === "yearly" ? "Choose the month to invoice in" : "Choose which months it runs in",
      });
    }
  });

/**
 * The anchor month to store: only quarterly and yearly schedules keep one,
 * and quarterly keeps 1–3 so the same months are always stored the same way.
 */
export function storedAnchorMonth(parsed: RecurringInvoiceParsed): number | null {
  return canonicalAnchorMonth(
    parsed.frequency,
    typeof parsed.anchorMonth === "number" ? parsed.anchorMonth : null,
  );
}

export type RecurringInvoiceParsed = z.infer<typeof recurringInvoiceSchema>;

export function recurringInvoiceRawFromFormData(
  formData: FormData,
): Record<string, unknown> {
  return {
    name: formData.get("name"),
    clientId: formData.get("clientId"),
    notes: formData.get("notes") ?? "",
    dayOfMonth: formData.get("dayOfMonth") ?? "1",
    frequency: formData.get("frequency") ?? "monthly",
    anchorMonth: formData.get("anchorMonth") ?? "",
    onGenerate: formData.get("onGenerate") ?? "draft",
    currency: formData.get("currency") ?? "",
    endsOn: formData.get("endsOn") ?? "",
    maxOccurrences: formData.get("maxOccurrences") ?? "",
    enabled: formData.get("enabled") ?? "true",
    lines: parseDocumentLinesJson(formData.get("linesJson")),
  };
}

export function parseRecurringInvoiceInput(raw: unknown) {
  return parseWithFieldErrors(recurringInvoiceSchema, raw);
}
