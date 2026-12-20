"use server";

import { refuseInDemo } from "@/lib/demo/guard";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, users } from "@/db/schema";
import { requireActionPermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { deleteCompanyById } from "@/lib/companies/delete";
import { mutate } from "@/lib/mutate";
import { financialYearEndMonth } from "@/lib/dates";
import { getOrCreateCompanySettings } from "@/lib/settings/queries";
import { storeCompanyLogo } from "@/lib/company-logo";
import { canStoreUtr, sealUtr, UTR_NOT_CONFIGURED_ERROR } from "@/lib/company-utr";
import { ensureLocalUser } from "@/lib/users";
import {
  companySettingsRawFromFormData,
  parseCompanySettingsInput,
  parseDeleteOwnCompanyInput,
} from "@/lib/settings/schema";
import type { ActionResult } from "@/actions/result";

export async function updateCompany(formData: FormData): Promise<ActionResult> {
  const parsed = parseCompanySettingsInput(
    companySettingsRawFromFormData(formData),
    { bankRequired: true },
  );
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  return mutate(
    "settings:manage",
    async ({ companyId }): Promise<ActionResult> => {
      const { financialYearStartMonth: fyStart, ...rest } = parsed.data;
      const current = await getOrCreateCompanySettings(companyId);
      // The form comes back with the stored UTR, opened. Only a changed one is
      // checked and sealed: an unchanged one stays as stored, so saving other
      // settings never fails for want of a key, re-seals it, or wipes one that
      // didn't open (its key is gone, so it reads as blank).
      const utrChanged = (rest.utr ?? null) !== (current.utr ?? null);
      if (utrChanged && !canStoreUtr(rest.utr)) {
        return { ok: false as const, error: UTR_NOT_CONFIGURED_ERROR, fieldErrors: { utr: UTR_NOT_CONFIGURED_ERROR } };
      }
      const patch = {
        name: rest.name,
        legalName: rest.legalName,
        vatRegistered: rest.vatRegistered,
        vatNumber: rest.vatRegistered ? rest.vatNumber : null,
        vatAccountingScheme: rest.vatAccountingScheme,
        defaultVatRate: rest.defaultVatRate,
        addressLines: rest.addressLines,
        email: rest.email,
        accountsEmail: rest.accountsEmail,
        bankAccountName: rest.bankAccountName,
        sortCode: rest.sortCode,
        accountNumber: rest.accountNumber,
        invoiceNumberPrefix: rest.invoiceNumberPrefix,
        quoteNumberPrefix: rest.quoteNumberPrefix,
        orderNumberPrefix: rest.orderNumberPrefix,
        creditNoteNumberPrefix: rest.creditNoteNumberPrefix,
        invoicePaymentTermsDays: rest.invoicePaymentTermsDays,
        // Sole traders' simplified expenses must use HMRC's rate.
        defaultMileageRatePence:
          current.entityType === "limited_company" ? rest.defaultMileageRatePence : null,
        bankProvider: rest.bankProvider,
        bankName: rest.bankName,
        openingCashPence: rest.openingCashPence,
        openingCashAsAt: rest.openingCashAsAt,
        companyNumber:
          current.entityType === "limited_company" ? rest.companyNumber : null,
        // A company's UTR for Corporation Tax, or a sole trader's for Self Assessment.
        ...(utrChanged ? { utr: sealUtr(rest.utr) } : {}),
        fixedAssetThresholdPence: rest.fixedAssetThresholdPence,
      };
      const db = getDb();
      let soleTrader = {};
      if (current.entityType === "sole_trader") {
        if (rest.ownerUserId) {
          const [member] = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, rest.ownerUserId), eq(users.companyId, companyId)))
            .limit(1);
          if (!member) {
            return {
              ok: false as const,
              error: "Choose the owner from the people in this business.",
              fieldErrors: { ownerUserId: "Choose the owner from the people in this business." },
            };
          }
        }
        soleTrader = {
          yearEndOnFifthApril: rest.yearEndOnFifthApril,
          accountingBasis: rest.accountingBasis,
          tradingStartedOn: rest.tradingStartedOn,
          ownerUserId: rest.ownerUserId,
        };
      }
      await db
        .update(companies)
        .set({
          ...patch,
          ...soleTrader,
          financialYearEndMonth: financialYearEndMonth(fyStart),
          updatedAt: new Date(),
        })
        .where(eq(companies.id, current.id));

      const logo = formData.get("logo");
      if (logo instanceof File && logo.size > 0) {
        const uploaded = await storeCompanyLogo(companyId, logo);
        if (!uploaded.ok) {
          return {
            ok: false as const,
            error: uploaded.error,
            fieldErrors: { logo: uploaded.error },
          };
        }
      }

      return { ok: true, id: current.id };
    },
    {
      audit: { action: "settings.update", entityType: "company_settings" },
      paths: ["/settings", "/settings/business", "/dashboard", "/spending", "/reports", "/transactions", "/year-end"],
    },
  );
}

export async function uploadLogo(formData: FormData): Promise<ActionResult> {
  const file = formData.get("logo");
  if (!(file instanceof File)) {
    return {
      ok: false,
      error: "Choose an image file",
      fieldErrors: { logo: "Choose an image file" },
    };
  }

  return mutate(
    "settings:manage",
    async ({ companyId, localUserId }) => {
      const uploaded = await storeCompanyLogo(companyId, file);
      if (!uploaded.ok) {
        return {
          ok: false as const,
          error: uploaded.error,
          fieldErrors: { logo: uploaded.error },
        };
      }

      await writeAudit({
        companyId,
        actorUserId: localUserId,
        action: "settings.logo",
        entityType: "company_settings",
        entityId: companyId,
        meta: { path: uploaded.path },
      });

      return { ok: true, id: companyId };
    },
    { paths: ["/settings", "/settings/business", "/dashboard"] },
  );
}

/**
 * Permanently delete the signed-in admin's company.
 * Bypasses suspended / billing read-only gates so teardown still works.
 */
export async function deleteCompany(
  confirmationName: string,
): Promise<ActionResult> {
  const parsed = parseDeleteOwnCompanyInput({ confirmationName });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      fieldErrors: parsed.fieldErrors,
    };
  }

  const authz = await requireActionPermission("settings:manage");
  if (!authz.ok) return authz;
  const refused = refuseInDemo(authz.user);
  if (refused) return refused;
  if (!authz.user.companyId) {
    return { ok: false, error: "Complete onboarding before using the dashboard." };
  }

  const companyId = authz.user.companyId;
  const localUserId = await ensureLocalUser(authz.user);
  const result = await deleteCompanyById(
    companyId,
    parsed.data.confirmationName,
    {
      actorUserId: localUserId,
      auditAction: "company.delete",
    },
  );
  if (!result.ok) return result;

  revalidatePath("/settings");
  revalidatePath("/settings/business");
  revalidatePath("/dashboard");
  revalidatePath("/onboarding");
  revalidatePath("/");
  revalidatePath("/platform/companies");

  return { ok: true, id: result.id };
}
