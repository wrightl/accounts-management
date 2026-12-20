import { z } from "zod";
import { resolveBankFieldsFromForm } from "@/lib/bank/resolve-bank-fields";
import {
  FORM_FIELD_ERROR_SUMMARY,
  parseWithFieldErrors,
  type ParseFail,
  type ParseOk,
} from "@/lib/validation/field-errors";
import { poundsToPence } from "@/lib/money";
import { parseUkVatNumber } from "@/lib/vat";
import type { BankProviderId } from "@/lib/bank/providers";
import { VAT_ACCOUNTING_SCHEMES } from "@/lib/vat-schemes";
import { hmrcMileageRatePence } from "@/lib/expenses/mileage";

const optionalText = z
  .string()
  .trim()
  .optional()
  .or(z.literal(""))
  .transform((v) => (v === "" ? null : (v ?? null)));

const prefixSchema = z
  .string()
  .trim()
  .min(1, "Enter a prefix")
  .max(10, "Prefix must be 10 characters or fewer")
  .regex(/^[A-Za-z0-9]+$/, "Prefix must be alphanumeric");

export const companySettingsFieldsSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a trading name")
      .max(200, "Trading name must be 200 characters or fewer"),
    legalName: z
      .string()
      .trim()
      .min(1, "Enter a legal name")
      .max(200, "Legal name must be 200 characters or fewer"),
    companyNumber: optionalText,
    utr: optionalText,
    vatRegistered: z
      .union([z.literal("on"), z.literal("true"), z.literal("1"), z.literal("")])
      .optional()
      .transform((v) => v === "on" || v === "true" || v === "1"),
    vatNumber: z.string().optional().or(z.literal("")),
    // No fallback: the scheme decides whether Alfa may work out the VAT return,
    // so a value that isn't one of these must fail rather than become "standard".
    vatAccountingScheme: z
      .enum(VAT_ACCOUNTING_SCHEMES, { error: "Choose a VAT accounting scheme" })
      .default("standard"),
    defaultVatRate: z.coerce
      .number({ error: "Enter a VAT rate between 0 and 100" })
      .int("Enter a whole-number VAT rate")
      .min(0, "VAT rate must be between 0 and 100")
      .max(100, "VAT rate must be between 0 and 100"),
    addressLines: optionalText,
    email: z
      .union([
        z.literal(""),
        z.string().trim().email("Enter a valid email address"),
      ])
      .transform((v) => (v === "" ? null : v)),
    accountsEmail: z
      .union([
        z.literal(""),
        z.string().trim().email("Enter a valid email address"),
      ])
      .optional()
      .transform((v) => (v ? v : null)),
    bankAccountName: optionalText,
    sortCode: optionalText,
    accountNumber: optionalText,
    financialYearStartMonth: z.coerce
      .number()
      .int()
      .min(1)
      .max(12),
    invoiceNumberPrefix: prefixSchema,
    quoteNumberPrefix: prefixSchema,
    orderNumberPrefix: prefixSchema,
    creditNoteNumberPrefix: prefixSchema,
    invoicePaymentTermsDays: z.coerce
      .number({ error: "Enter payment terms in days" })
      .int()
      .min(1, "Payment terms must be between 1 and 365 days")
      .max(365, "Payment terms must be between 1 and 365 days"),
    /** A limited company's own lower mileage rate; blank for HMRC's rate. */
    defaultMileageRatePence: z
      .string()
      .trim()
      .optional()
      .transform((v, ctx) => {
        if (!v) return null;
        const pence = Number(v);
        const hmrc = hmrcMileageRatePence();
        if (!Number.isInteger(pence) || pence < 1 || pence >= hmrc) {
          ctx.addIssue({
            code: "custom",
            message: `Enter a whole number of pence below HMRC's rate of ${hmrc}p, or leave it blank to use HMRC's rate`,
          });
          return z.NEVER;
        }
        return pence;
      }),
    bankProvider: z.string().optional().or(z.literal("")),
    bankName: z.string().optional().or(z.literal("")),
    /** Optional GBP string for spreadsheet cutover cash; empty clears. */
    openingCashGbp: z.string().optional().or(z.literal("")),
    openingCashAsAt: z.string().optional().or(z.literal("")),
    /** Sole trader: "tax_year" (6 April to 5 April) or "month_end". */
    yearEnd: z.enum(["tax_year", "month_end"]).optional().or(z.literal("")),
    /** Sole trader: "cash", "accruals", or empty while not yet chosen. */
    accountingBasis: z.enum(["cash", "accruals"]).optional().or(z.literal("")),
    tradingStartedOn: z.string().optional().or(z.literal("")),
    ownerUserId: z.string().optional().or(z.literal("")),
    /** GBP string; equipment above this is listed at the year end as a possible fixed asset. */
    fixedAssetThresholdGbp: z.string().optional().or(z.literal("")),
  })
  .superRefine((data, ctx) => {
    const startedRaw = (data.tradingStartedOn ?? "").trim();
    if (startedRaw && !/^\d{4}-\d{2}-\d{2}$/.test(startedRaw)) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a valid date",
        path: ["tradingStartedOn"],
      });
    }
    const thresholdRaw = (data.fixedAssetThresholdGbp ?? "").trim();
    if (thresholdRaw) {
      let pence = -1;
      try {
        pence = poundsToPence(thresholdRaw);
      } catch {
        // Reported below.
      }
      if (pence < 0) {
        ctx.addIssue({
          code: "custom",
          message: "Enter an amount in pounds, such as 250",
          path: ["fixedAssetThresholdGbp"],
        });
      }
    }
    if (data.vatRegistered) {
      const vat = parseUkVatNumber(String(data.vatNumber ?? ""));
      if (!vat.ok) {
        ctx.addIssue({
          code: "custom",
          message: vat.message,
          path: ["vatNumber"],
        });
      }
    }
    const cashRaw = (data.openingCashGbp ?? "").trim();
    const asAtRaw = (data.openingCashAsAt ?? "").trim();
    if (cashRaw && !asAtRaw) {
      ctx.addIssue({
        code: "custom",
        message: "Enter the cutover date for opening cash",
        path: ["openingCashAsAt"],
      });
    }
    if (asAtRaw && !cashRaw) {
      ctx.addIssue({
        code: "custom",
        message: "Enter the opening cash amount",
        path: ["openingCashGbp"],
      });
    }
    if (asAtRaw && !/^\d{4}-\d{2}-\d{2}$/.test(asAtRaw)) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a valid date",
        path: ["openingCashAsAt"],
      });
    }
    if (cashRaw) {
      try {
        poundsToPence(cashRaw);
      } catch {
        ctx.addIssue({
          code: "custom",
          message: "Enter a valid amount in pounds",
          path: ["openingCashGbp"],
        });
      }
    }
  })
  .transform((data) => {
    let vatNumber: string | null = null;
    if (data.vatRegistered) {
      const vat = parseUkVatNumber(String(data.vatNumber ?? ""));
      vatNumber = vat.ok ? vat.value : null;
    }
    const cashRaw = (data.openingCashGbp ?? "").trim();
    const asAtRaw = (data.openingCashAsAt ?? "").trim();
    const openingCashPence = cashRaw ? poundsToPence(cashRaw) : null;
    const openingCashAsAt = asAtRaw || null;
    const {
      openingCashGbp: _g,
      openingCashAsAt: _a,
      yearEnd,
      accountingBasis,
      tradingStartedOn,
      ownerUserId,
      fixedAssetThresholdGbp,
      ...rest
    } = data;
    const thresholdRaw = (fixedAssetThresholdGbp ?? "").trim();
    return {
      ...rest,
      vatNumber,
      openingCashPence,
      openingCashAsAt,
      // Unset on a form that doesn't show the choice (a limited company's): keep the default.
      yearEndOnFifthApril: yearEnd !== "month_end",
      accountingBasis: accountingBasis || null,
      tradingStartedOn: (tradingStartedOn ?? "").trim() || null,
      ownerUserId: (ownerUserId ?? "").trim() || null,
      fixedAssetThresholdPence: thresholdRaw ? poundsToPence(thresholdRaw) : 25000,
    };
  });

export type CompanySettingsParsed = Omit<
  z.infer<typeof companySettingsFieldsSchema>,
  | "bankProvider"
  | "bankName"
  | "vatNumber"
  | "openingCashGbp"
  | "openingCashAsAt"
  | "yearEnd"
  | "accountingBasis"
  | "tradingStartedOn"
  | "ownerUserId"
  | "fixedAssetThresholdGbp"
> & {
  yearEndOnFifthApril: boolean;
  accountingBasis: "cash" | "accruals" | null;
  tradingStartedOn: string | null;
  ownerUserId: string | null;
  fixedAssetThresholdPence: number;
  vatNumber: string | null;
  bankProvider: BankProviderId | null;
  bankName: string | null;
  openingCashPence: number | null;
  openingCashAsAt: string | null;
};

export function companySettingsRawFromFormData(formData: FormData): Record<string, unknown> {
  return {
    name: formData.get("name"),
    legalName: formData.get("legalName"),
    companyNumber: formData.get("companyNumber") ?? "",
    utr: formData.get("utr") ?? "",
    vatRegistered: formData.get("vatRegistered") ?? "",
    vatNumber: formData.get("vatNumber") ?? "",
    vatAccountingScheme: formData.get("vatAccountingScheme") ?? "standard",
    defaultVatRate: formData.get("defaultVatRate") ?? "20",
    addressLines: formData.get("addressLines") ?? "",
    email: formData.get("email") ?? "",
    accountsEmail: formData.get("accountsEmail") ?? "",
    bankAccountName: formData.get("bankAccountName") ?? "",
    sortCode: formData.get("sortCode") ?? "",
    accountNumber: formData.get("accountNumber") ?? "",
    financialYearStartMonth: formData.get("financialYearStartMonth") ?? "4",
    invoiceNumberPrefix: formData.get("invoiceNumberPrefix") ?? "DD",
    quoteNumberPrefix: formData.get("quoteNumberPrefix") ?? "Q",
    orderNumberPrefix: formData.get("orderNumberPrefix") ?? "O",
    creditNoteNumberPrefix: formData.get("creditNoteNumberPrefix") ?? "CN",
    invoicePaymentTermsDays: formData.get("invoicePaymentTermsDays") ?? "14",
    defaultMileageRatePence: formData.get("defaultMileageRatePence") ?? "",
    bankProvider: formData.get("bankProvider") ?? "",
    bankName: formData.get("bankName") ?? "",
    openingCashGbp: formData.get("openingCashGbp") ?? "",
    openingCashAsAt: formData.get("openingCashAsAt") ?? "",
    yearEnd: formData.get("yearEnd") ?? "",
    accountingBasis: formData.get("accountingBasis") ?? "",
    tradingStartedOn: formData.get("tradingStartedOn") ?? "",
    ownerUserId: formData.get("ownerUserId") ?? "",
    fixedAssetThresholdGbp: formData.get("fixedAssetThresholdGbp") ?? "",
  };
}

export function parseCompanySettingsInput(
  raw: unknown,
  opts: { bankRequired: boolean } = { bankRequired: true },
):
  | ParseOk<CompanySettingsParsed>
  | ParseFail {
  const parsed = parseWithFieldErrors(companySettingsFieldsSchema, raw);
  if (!parsed.ok) return parsed;

  const bank = resolveBankFieldsFromForm({
    bankProvider:
      typeof raw === "object" && raw && "bankProvider" in raw
        ? (raw as { bankProvider: unknown }).bankProvider
        : "",
    bankName:
      typeof raw === "object" && raw && "bankName" in raw
        ? (raw as { bankName: unknown }).bankName
        : "",
    required: opts.bankRequired,
  });

  if (!bank.ok) {
    const field =
      bank.error.toLowerCase().includes("bank name") ? "bankName" : "bankProvider";
    return {
      ok: false,
      fieldErrors: { [field]: bank.error },
      error: FORM_FIELD_ERROR_SUMMARY,
    };
  }

  return {
    ok: true,
    data: {
      ...parsed.data,
      bankProvider: bank.value.bankProvider,
      bankName: bank.value.bankName,
    },
  };
}

export const deleteOwnCompanySchema = z.object({
  confirmationName: z
    .string()
    .trim()
    .min(1, "Type the company name to confirm deletion"),
});

export type DeleteOwnCompanyParsed = z.infer<typeof deleteOwnCompanySchema>;

export function parseDeleteOwnCompanyInput(
  raw: unknown,
): ParseOk<DeleteOwnCompanyParsed> | ParseFail {
  return parseWithFieldErrors(deleteOwnCompanySchema, raw);
}
