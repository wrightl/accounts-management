import { poundsInputToPence } from "@/lib/income-tax/mtd";
import { z } from "zod";
import {
  parseWithFieldErrors,
  type ParseFail,
  type ParseOk,
} from "@/lib/validation/field-errors";
import { companiesHouseDetailsSchema } from "@/lib/companies-house/schema";
import { parseUkVatNumber } from "@/lib/vat";
import {
  CLIENT_KIND_IDS,
  PAID_BY_IDS,
  YEARLY_INCOME_IDS,
  type BusinessProfile,
} from "@/lib/onboarding/business";

const optionalText = z
  .string()
  .trim()
  .optional()
  .or(z.literal(""))
  .transform((v) => (v === "" ? null : (v ?? null)));

/** A choice from a fixed list, or null when it was left blank. */
function optionalChoice<T extends string>(ids: readonly [T, ...T[]]) {
  return z
    .union([z.literal(""), z.enum(ids)])
    .optional()
    .transform((v): T | null => (v ? v : null));
}

const shared = {
  userName: z
    .string()
    .trim()
    .min(1, "Enter your name")
    .max(200, "Name must be 200 characters or fewer"),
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
  addressLines: optionalText,
  email: z
    .union([
      z.literal(""),
      z.string().trim().email("Enter a valid email address"),
    ])
    .transform((v) => (v === "" ? null : v)),
  financialYearEndMonth: z.coerce.number().int().min(1).max(12),
  // About the business, in everyday words. All optional.
  businessDoes: z
    .string()
    .trim()
    .max(200, "Keep this to 200 characters or fewer")
    .optional()
    .transform((v) => v || null),
  clientKind: optionalChoice(CLIENT_KIND_IDS),
  paidBy: optionalChoice(PAID_BY_IDS),
  yearlyIncome: optionalChoice(YEARLY_INCOME_IDS),
  vatRegistered: z
    .enum(["yes", "no"], { message: "Say whether the business is VAT registered" })
    .transform((v) => v === "yes"),
  vatNumber: z.string().trim().optional(),
};

const onboardingFields = z.discriminatedUnion("entityType", [
  z.object({
    entityType: z.literal("limited_company"),
    ...shared,
    companyNumber: z
      .string()
      .trim()
      .min(1, "Enter a company number")
      .max(20, "Company number must be 20 characters or fewer"),
    // Filled from a Companies House lookup; all optional.
    ...companiesHouseDetailsSchema.shape,
  }),
  z.object({
    entityType: z.literal("sole_trader"),
    ...shared,
    utr: optionalText,
    // Income from self-employment and property last tax year, for the Making Tax Digital check.
    mtdIncome: z
      .string()
      .trim()
      .optional()
      .transform((v, ctx) => {
        if (!v) return null;
        const pence = poundsInputToPence(v);
        if (pence === null) {
          ctx.addIssue({ code: "custom", message: "Enter an amount in pounds, like 32,500" });
          return z.NEVER;
        }
        return pence;
      }),
  }),
]);

/** The VAT number is needed, and checked, only when the business is VAT registered. */
export const onboardingSchema = onboardingFields.transform((data, ctx) => {
  if (!data.vatRegistered) return { ...data, vatNumber: null };
  const vat = parseUkVatNumber(data.vatNumber ?? "");
  if (!vat.ok) {
    ctx.addIssue({ code: "custom", message: vat.message, path: ["vatNumber"] });
    return z.NEVER;
  }
  return { ...data, vatNumber: vat.value };
});

export type OnboardingParsed = z.infer<typeof onboardingSchema>;

/** The business answers as the company stores them. */
export function businessProfileOf(data: OnboardingParsed): BusinessProfile {
  return {
    does: data.businessDoes,
    clients: data.clientKind,
    paidBy: data.paidBy,
    yearlyIncome: data.yearlyIncome,
  };
}

function businessRaw(formData: FormData): Record<string, unknown> {
  return {
    businessDoes: formData.get("businessDoes") ?? "",
    clientKind: formData.get("clientKind") ?? "",
    paidBy: formData.get("paidBy") ?? "",
    yearlyIncome: formData.get("yearlyIncome") ?? "",
    vatRegistered: formData.get("vatRegistered") ?? undefined,
    vatNumber: formData.get("vatNumber") ?? "",
  };
}

export function onboardingRawFromFormData(formData: FormData): Record<string, unknown> {
  const entityType = formData.get("entityType");
  if (entityType === "sole_trader") {
    return {
      ...businessRaw(formData),
      entityType: "sole_trader",
      userName: formData.get("userName"),
      name: formData.get("name"),
      legalName: formData.get("legalName"),
      utr: formData.get("utr") ?? "",
      mtdIncome: formData.get("mtdIncome") ?? "",
      addressLines: formData.get("addressLines") ?? "",
      email: formData.get("email") ?? "",
      // A sole trader's year is the tax year, 6 April to 5 April. It can be changed in Settings.
      financialYearEndMonth: "3",
    };
  }
  return {
    ...businessRaw(formData),
    entityType: "limited_company",
    userName: formData.get("userName"),
    name: formData.get("name"),
    legalName: formData.get("legalName"),
    companyNumber: formData.get("companyNumber"),
    incorporatedOn: formData.get("incorporatedOn") ?? "",
    accountsDue: formData.get("accountsDue") ?? "",
    confirmationStatementDue: formData.get("confirmationStatementDue") ?? "",
    directorNames: formData.get("directorNames") ?? "",
    addressLines: formData.get("addressLines") ?? "",
    email: formData.get("email") ?? "",
    financialYearEndMonth: formData.get("financialYearEndMonth") ?? "3",
  };
}

export function parseOnboardingInput(
  raw: unknown,
): ParseOk<OnboardingParsed> | ParseFail {
  return parseWithFieldErrors(onboardingSchema, raw);
}

/** The steps of the sign-up wizard after the plan and business type. */
export type OnboardingStepId = "essentials" | "tax" | "about" | "work";

/**
 * Which step asks each field, so a step checks only its own fields and an
 * error found at the end opens the step that has the field. Everything
 * required is on "essentials"; the other steps can be skipped. "work" posts
 * only `easier` and the menu answers, which aren't in the schema.
 */
export const ONBOARDING_STEP_FIELDS: Record<OnboardingStepId, readonly string[]> = {
  essentials: [
    "entityType",
    "userName",
    "name",
    "legalName",
    "companyNumber",
    "incorporatedOn",
    "accountsDue",
    "confirmationStatementDue",
    "directorNames",
    "addressLines",
    "financialYearEndMonth",
    "vatRegistered",
    "vatNumber",
  ],
  tax: ["utr", "mtdIncome"],
  about: ["email", "businessDoes", "clientKind", "paidBy", "yearlyIncome"],
  work: [],
};

/** The wizard's steps for a business type: only a sole trader has tax questions. */
export function onboardingStepsFor(entityType: "limited_company" | "sole_trader"): OnboardingStepId[] {
  return entityType === "sole_trader"
    ? ["essentials", "tax", "about", "work"]
    : ["essentials", "about", "work"];
}

/** The step that asks a field; anything unknown counts as essentials, the step that can't be skipped. */
export function onboardingStepOf(field: string): OnboardingStepId {
  const step = (Object.keys(ONBOARDING_STEP_FIELDS) as OnboardingStepId[]).find((id) =>
    ONBOARDING_STEP_FIELDS[id].includes(field),
  );
  return step ?? "essentials";
}
