import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { EXPENSE_CATEGORIES } from "@/lib/expenses/categories";
import { HMRC_EXPENSE_LINES, HMRC_LINE_LABEL, resolveMapping, UNCATEGORISED } from "@/lib/income-tax/categories";
import { getCategoryMappings } from "@/lib/income-tax/period-summary";
import { getIncomeTaxSettings } from "@/lib/income-tax/settings";
import { CategoryMappingForm } from "@/components/income-tax/category-mapping-form";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "HMRC expense lines" };

export default async function IncomeTaxCategoriesPage() {
  const { companyId } = await guardTenantPage("filing:read");
  const settings = await getIncomeTaxSettings(companyId);
  if (settings.entityType !== "sole_trader") notFound();
  const [saved, canEdit] = await Promise.all([getCategoryMappings(companyId), hasPermission("tax:prepare")]);
  const rows = [...EXPENSE_CATEGORIES, UNCATEGORISED].map((category) => {
    const m = resolveMapping(category, saved);
    return { category, line: m.line, disallowable: m.disallowable, confirmed: m.confirmed, check: m.check };
  });

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="HMRC expense lines"
        description="Where each of your expense categories goes in your quarterly updates to HMRC."
        backHref="/income-tax"
        backLabel="Income Tax"
      />
      <p className="mt-6 text-sm text-muted">
        HMRC asks for expenses under its own headings, the same ones as the self-employment pages of a tax return. Alfa
        suggests a heading for each category. The ones marked need a check, ideally by your accountant, because the
        right heading depends on what the costs were. Mark a category disallowable when it&apos;s in your books but
        can&apos;t be claimed against tax, such as client entertainment.
      </p>
      <div className="mt-6">
        <CategoryMappingForm
          rows={rows}
          lines={HMRC_EXPENSE_LINES.map((l) => ({ value: l, label: HMRC_LINE_LABEL[l] }))}
          canEdit={canEdit}
        />
      </div>
    </div>
  );
}
