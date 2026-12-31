import { z } from "zod";
import { lineTaxCodeSchema } from "@/lib/documents/schema";
import { EXPENSE_CATEGORIES, MILEAGE_CATEGORY } from "@/lib/expenses/categories";
import {
  hmrcMileageRatePence,
  VEHICLE_TYPES,
  vehicleTypeOf,
  mileageAmountPence,
} from "@/lib/expenses/mileage";
import { HOME_BASES, HOME_CATEGORY, priceHomeClaim, type HomeClaim } from "@/lib/expenses/home";
import { poundsToPence } from "@/lib/money";
import {
  FORM_FIELD_ERROR_SUMMARY,
  parseWithFieldErrors,
  type ParseFail,
  type ParseOk,
} from "@/lib/validation/field-errors";

/** A date field: undefined when the caller left it out, null when blank. */
const optionalIsoDate = z
  .string()
  .trim()
  .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), { message: "Enter a valid date" })
  .transform((v) => (v === "" ? null : v))
  .optional();

export const expenseFieldsSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, "Enter a description")
    .max(500, "Description must be 500 characters or fewer"),
  category: z
    .enum(EXPENSE_CATEGORIES)
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? "" : v)),
  spentAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date")
    .optional()
    .or(z.literal("")),
  amountPounds: z.string().trim().optional().or(z.literal("")).default(""),
  /** Currency paid in; GBP unless the receipt was in another currency. */
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Choose a currency")
    .optional()
    .or(z.literal(""))
    .transform((v) => v || "GBP"),
  /** The amount in `currency` when that isn't GBP. */
  originalAmount: z.string().trim().optional().or(z.literal("")).default(""),
  status: z
    .string()
    .refine(
      (v): v is "recorded" | "reimbursable" | "company_paid" =>
        v === "recorded" || v === "reimbursable" || v === "company_paid",
      { message: "Select a status" },
    ),
  billable: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
  clientId: z
    .string()
    .uuid("Select a client")
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? null : v)),
  orderId: z
    .string()
    .uuid("Choose an order")
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? null : v)),
  paidByUserId: z
    .string()
    .uuid("Select who paid")
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? null : v)),
  useMileage: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
  mileageMiles: z
    .string()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? null : Number(v))),
  mileageRatePence: z
    .string()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" || !v ? null : Number(v))),
  /** Blank for apps that don't ask: a car or van. */
  vehicleType: z
    .enum(VEHICLE_TYPES, { error: "Choose the vehicle" })
    .optional()
    .or(z.literal(""))
    .transform((v) => v || null),
  /** Set to claim use of home at HMRC's flat rate; blank for actual costs. */
  homeBasis: z
    .enum(HOME_BASES, { error: "Choose how to claim" })
    .optional()
    .or(z.literal(""))
    .transform((v) => v || null),
  /** YYYY-MM */
  homeMonth: z.string().trim().optional().default(""),
  homeHours: z.string().trim().optional().transform((v) => (v ? Number(v) : null)),
  homeWeeks: z.string().trim().optional().transform((v) => (v ? Number(v) : null)),
  /** Who worked from home, when nobody is named as the payer. */
  homeWorkerId: z
    .string()
    .uuid("Choose who worked from home")
    .optional()
    .or(z.literal(""))
    .transform((v) => v || null),
  /** The period the cost pays for, when longer than the day it was spent. Left out by callers that don't set it. */
  coversFrom: optionalIsoDate,
  coversTo: optionalIsoDate,
  taxCode: lineTaxCodeSchema("purchases"),
  /** VAT in pounds when it was read from the receipt or typed; blank to work it out from the rate. */
  vatPounds: z.string().trim().optional(),
  /** Where vatPounds came from: "receipt" or "manual". Anything else works the VAT out. */
  vatSource: z.enum(["derived", "receipt", "manual"]).optional().catch(undefined),
  vatRate: z.coerce
    .number({ error: "Enter a VAT rate between 0 and 100" })
    .int("Enter a whole-number VAT rate")
    .min(0, "VAT rate must be between 0 and 100")
    .max(100, "VAT rate must be between 0 and 100")
    .refine((r) => r === 0 || r === 5 || r === 20, "Choose a tax code")
    .optional(),
});

/** The covered period on its own, for changing it without touching the rest of the expense. */
export const expenseCoverDatesSchema = z.object({
  coversFrom: optionalIsoDate,
  coversTo: optionalIsoDate,
});

/** Field errors when a covered period has a start with no end, or ends before it starts. */
export function coverDatesError(
  coversFrom: string | null | undefined,
  coversTo: string | null | undefined,
): Record<string, string> | null {
  if (coversFrom && !coversTo) return { coversTo: "Enter the date this cost covers to" };
  if (coversFrom && coversTo && coversTo < coversFrom) {
    return { coversTo: "Covers to must be on or after covers from" };
  }
  return null;
}

export type ExpenseFieldsParsed = z.infer<typeof expenseFieldsSchema>;

export type ExpenseParsed = ExpenseFieldsParsed & {
  /** Sterling. For a foreign expense, 0 means convert the original amount. */
  amountPence: number;
  /** The foreign currency, or null for sterling (and always for mileage). */
  foreignCurrency: string | null;
  /** The amount in foreignCurrency, in minor units; null for sterling. */
  originalAmountMinor: number | null;
  resolvedMileageMiles: number | null;
  resolvedMileageRatePence: number | null;
  /** Use of home at HMRC's flat rate, or null for anything else. */
  homeClaim: HomeClaim | null;
};

export function expenseRawFromFormData(formData: FormData): Record<string, unknown> {
  return {
    description: formData.get("description"),
    category: formData.get("category") ?? "",
    spentAt: formData.get("spentAt") ?? "",
    amountPounds: formData.get("amountPounds") ?? "",
    currency: formData.get("currency") ?? "",
    originalAmount: formData.get("originalAmount") ?? "",
    status: formData.get("status") ?? "",
    billable: formData.get("billable") ?? "",
    clientId: formData.get("clientId") ?? "",
    orderId: formData.get("orderId") ?? "",
    paidByUserId: formData.get("paidByUserId") ?? "",
    useMileage: formData.get("useMileage") ?? "",
    mileageMiles: formData.get("mileageMiles") ?? "",
    mileageRatePence: formData.get("mileageRatePence") ?? "",
    vehicleType: formData.get("vehicleType") ?? "",
    homeBasis: formData.get("homeBasis") ?? "",
    homeMonth: formData.get("homeMonth") ?? "",
    homeHours: formData.get("homeHours") ?? "",
    homeWeeks: formData.get("homeWeeks") ?? "",
    homeWorkerId: formData.get("homeWorkerId") ?? "",
    coversFrom: formData.get("coversFrom") ?? undefined,
    coversTo: formData.get("coversTo") ?? undefined,
    taxCode: formData.get("taxCode") ?? "",
    vatPounds: formData.get("vatPounds") ?? undefined,
    vatSource: formData.get("vatSource") ?? undefined,
    vatRate: formData.get("vatRate") ?? "0",
  };
}

function resolveExpenseAmount(
  data: ExpenseFieldsParsed,
  opts: { allowZero?: boolean },
):
  | {
      ok: true;
      amountPence: number;
      foreignCurrency: string | null;
      originalAmountMinor: number | null;
      mileageMiles: number | null;
      mileageRatePence: number | null;
      homeClaim?: HomeClaim;
    }
  | { ok: false; fieldErrors: Record<string, string> } {
  if (data.useMileage) {
    if (
      data.mileageMiles == null ||
      !Number.isFinite(data.mileageMiles) ||
      data.mileageMiles <= 0
    ) {
      return {
        ok: false,
        fieldErrors: { mileageMiles: "Enter a positive number of miles" },
      };
    }
    // Provisional: the save applies the business's mileage policy (see priceMileageClaim).
    const rate = data.mileageRatePence ?? hmrcMileageRatePence(data.spentAt, vehicleTypeOf(data.vehicleType));
    if (!Number.isFinite(rate) || rate <= 0) {
      return {
        ok: false,
        fieldErrors: { mileageRatePence: "Enter a positive mileage rate" },
      };
    }
    try {
      return {
        ok: true,
        amountPence: mileageAmountPence(data.mileageMiles, rate),
        foreignCurrency: null,
        originalAmountMinor: null,
        mileageMiles: Math.round(data.mileageMiles),
        mileageRatePence: Math.round(rate),
      };
    } catch (e) {
      return {
        ok: false,
        fieldErrors: {
          mileageMiles: e instanceof Error ? e.message : "Invalid mileage",
        },
      };
    }
  }

  if (data.homeBasis && data.category === HOME_CATEGORY) {
    const home = priceHomeClaim({
      basis: data.homeBasis,
      month: data.homeMonth,
      hours: data.homeHours,
      weeks: data.homeWeeks,
    });
    if (!home.ok) return home;
    return {
      ok: true,
      amountPence: home.amountPence,
      foreignCurrency: null,
      originalAmountMinor: null,
      mileageMiles: null,
      mileageRatePence: null,
      homeClaim: home.claim,
    };
  }

  const foreignCurrency = data.currency === "GBP" ? null : data.currency;
  let originalAmountMinor: number | null = null;
  if (foreignCurrency) {
    try {
      originalAmountMinor = poundsToPence(data.originalAmount);
    } catch {
      return {
        ok: false,
        fieldErrors: { originalAmount: "Enter a valid amount" },
      };
    }
    if (originalAmountMinor <= 0 && !opts.allowZero) {
      return {
        ok: false,
        fieldErrors: { originalAmount: "Amount must be positive" },
      };
    }
  }

  try {
    const amountPence = poundsToPence(data.amountPounds);
    if (amountPence < 0) {
      return {
        ok: false,
        fieldErrors: { amountPounds: "Amount must be positive" },
      };
    }
    // A foreign expense with no sterling amount is converted when saved.
    if (amountPence === 0 && !opts.allowZero && !foreignCurrency) {
      return {
        ok: false,
        fieldErrors: { amountPounds: "Amount must be positive" },
      };
    }
    return {
      ok: true,
      amountPence,
      foreignCurrency,
      originalAmountMinor,
      mileageMiles: null,
      mileageRatePence: null,
    };
  } catch (e) {
    return {
      ok: false,
      fieldErrors: {
        amountPounds: e instanceof Error ? e.message : "Invalid amount",
      },
    };
  }
}

/** Shared paid-by / company-paid normalisation used by actions and client UX. */
export function normalizeExpensePaymentFields(data: {
  status: "recorded" | "reimbursable" | "company_paid";
  paidByUserId: string | null;
}):
  | { ok: true; status: typeof data.status; paidByUserId: string | null }
  | { ok: false; fieldErrors: Record<string, string>; error: string } {
  if (data.status === "company_paid") {
    return { ok: true, status: data.status, paidByUserId: null };
  }
  if (data.status === "reimbursable" && !data.paidByUserId) {
    return {
      ok: false,
      fieldErrors: {
        paidByUserId: "Select who paid for reimbursable expenses",
      },
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }
  return { ok: true, status: data.status, paidByUserId: data.paidByUserId };
}

export const MILEAGE_NEEDS_MILES =
  "Mileage is for mileage claims. Log it as a mileage allowance with the miles, or pick another category.";

export function parseExpenseInput(
  raw: unknown,
  opts: { allowZeroAmount?: boolean } = {},
): ParseOk<ExpenseParsed> | ParseFail {
  const parsed = parseWithFieldErrors(expenseFieldsSchema, raw);
  if (!parsed.ok) return parsed;

  const covers = coverDatesError(parsed.data.coversFrom, parsed.data.coversTo);
  if (covers) return { ok: false, fieldErrors: covers, error: FORM_FIELD_ERROR_SUMMARY };

  const amountResult = resolveExpenseAmount(parsed.data, {
    allowZero: opts.allowZeroAmount,
  });
  if (!amountResult.ok) {
    return {
      ok: false,
      fieldErrors: amountResult.fieldErrors,
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }
  // Mileage holds mileage claims only, kept apart from actual vehicle costs.
  if (parsed.data.category === MILEAGE_CATEGORY && amountResult.mileageMiles == null) {
    return {
      ok: false,
      fieldErrors: { category: MILEAGE_NEEDS_MILES },
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }

  return {
    ok: true,
    data: {
      ...parsed.data,
      amountPence: amountResult.amountPence,
      foreignCurrency: amountResult.foreignCurrency,
      originalAmountMinor: amountResult.originalAmountMinor,
      resolvedMileageMiles: amountResult.mileageMiles,
      resolvedMileageRatePence: amountResult.mileageRatePence,
      homeClaim: amountResult.homeClaim ?? null,
    },
  };
}

export function parseExpenseImportCsvFile(
  formData: FormData,
): ParseOk<{ file: File }> | ParseFail {
  const file = formData.get("csv");
  if (!(file instanceof File) || file.size === 0) {
    return {
      ok: false,
      fieldErrors: { csv: "Choose a CSV file" },
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }
  if (file.size > 2 * 1024 * 1024) {
    return {
      ok: false,
      fieldErrors: { csv: "CSV must be under 2 MB" },
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }
  return { ok: true, data: { file } };
}
