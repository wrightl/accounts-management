import type { Metadata } from "next";
import Link from "next/link";
import { guardTenantPage } from "@/lib/auth";
import { listCategoryRules } from "@/lib/bank/category-rules";
import { listBankSpendingCategoryNames } from "@/lib/bank/spending-categories";
import { CategoryRulesList } from "@/components/settings/category-rules-list";
import { SettingsPageHeader, SETTINGS_FORM_WIDTH } from "@/components/settings/settings-page-header";

export const metadata: Metadata = { title: "Category rules" };

export default async function CategoryRulesPage() {
  const { companyId, allows } = await guardTenantPage("accounts:write");
  const [rules, customCategories] = await Promise.all([
    listCategoryRules(companyId),
    listBankSpendingCategoryNames(companyId),
  ]);

  return (
    <div>
      <SettingsPageHeader
        title="Category rules"
        description="Payees Alfa puts in the same category every time, so you don't have to."
      />
      <div className={SETTINGS_FORM_WIDTH}>
        {rules.length === 0 ? (
          <p className="text-sm text-muted">
            No rules yet. When you change a payment&apos;s category on{" "}
            <Link href="/transactions" className="underline">
              Transactions
            </Link>
            , Alfa offers to do the same for that payee every time.
          </p>
        ) : (
          <>
            <p className="mb-4 text-sm text-muted">
              Rules apply to new bank payments as they arrive. Changing or removing a rule
              doesn&apos;t change payments already categorised.
            </p>
            <CategoryRulesList
              rules={rules.map((r) => ({ id: r.id, payeeLabel: r.payeeLabel, category: r.category }))}
              customCategories={customCategories}
              canEdit={allows("accounts:write")}
            />
          </>
        )}
      </div>
    </div>
  );
}
