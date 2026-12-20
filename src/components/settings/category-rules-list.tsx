"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteCategoryRuleAction, updateCategoryRuleAction } from "@/actions/category-rules";
import { useAlert } from "@/components/ui/alert-dialog";
import { buttonClasses } from "@/components/ui/button";
import { FieldError, Select } from "@/components/ui/form";
import { bankCategoryOptionGroups, formatBankCategory } from "@/lib/bank/categories";
import type { CategoryOptionGroup } from "@/lib/categories/catalogue";
import { CategoryOptions } from "@/components/ui/category-options";

export type CategoryRuleView = {
  id: string;
  payeeLabel: string;
  category: string | null;
};

function RuleRow({
  rule,
  options,
  canEdit,
}: {
  rule: CategoryRuleView;
  options: readonly CategoryOptionGroup[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const { confirm } = useAlert();
  const [editing, setEditing] = useState(false);
  const [category, setCategory] = useState(rule.category ?? "");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error ?? "That didn't work. Try again.");
        return;
      }
      setEditing(false);
      router.refresh();
    });
  };

  const sentence =
    rule.category === null ? (
      <>
        Don&apos;t offer a rule for <strong>{rule.payeeLabel}</strong>
      </>
    ) : (
      <>
        Payments to <strong>{rule.payeeLabel}</strong> go in{" "}
        <strong>{formatBankCategory(rule.category)}</strong>
      </>
    );

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4">
      {editing ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            Payments to <strong>{rule.payeeLabel}</strong> go in
          </span>
          <Select
            aria-label={`Category for ${rule.payeeLabel}`}
            className="min-w-[10rem] py-1 text-sm"
            value={category}
            disabled={pending}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">Choose a category</option>
            <CategoryOptions groups={options} />
          </Select>
        </div>
      ) : (
        <p className="text-sm">{sentence}</p>
      )}
      {canEdit ? (
        <div className="flex gap-1">
          {editing ? (
            <>
              <button
                type="button"
                className={buttonClasses("secondary", "px-4 py-1")}
                disabled={pending || !category}
                onClick={() => run(() => updateCategoryRuleAction(rule.id, category))}
              >
                Save
              </button>
              <button
                type="button"
                className={buttonClasses("ghost", "px-4 py-1")}
                disabled={pending}
                onClick={() => {
                  setEditing(false);
                  setCategory(rule.category ?? "");
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={buttonClasses("ghost", "px-4 py-1")}
                aria-label={`Change the rule for ${rule.payeeLabel}`}
                onClick={() => setEditing(true)}
              >
                {rule.category === null ? "Make a rule" : "Change"}
              </button>
              <button
                type="button"
                className={buttonClasses("ghost", "border-transparent px-4 py-1")}
                aria-label={`Remove the rule for ${rule.payeeLabel}`}
                disabled={pending}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Remove this rule?",
                    message:
                      "Payments already categorised keep their category. New payments to this payee won't be categorised for you.",
                    confirmLabel: "Remove",
                  });
                  if (ok) run(() => deleteCategoryRuleAction(rule.id));
                }}
              >
                Remove
              </button>
            </>
          )}
        </div>
      ) : null}
      {error ? (
        <div className="basis-full">
          <FieldError>{error}</FieldError>
        </div>
      ) : null}
    </li>
  );
}

/** Each rule as a sentence, with Change and Remove. */
export function CategoryRulesList({
  rules,
  customCategories,
  canEdit,
}: {
  rules: CategoryRuleView[];
  customCategories: readonly string[];
  canEdit: boolean;
}) {
  const options = bankCategoryOptionGroups(customCategories);
  return (
    <ul className="divide-y divide-border rounded-2xl border border-border bg-surface" aria-label="Category rules">
      {rules.map((rule) => (
        <RuleRow key={rule.id} rule={rule} options={options} canEdit={canEdit} />
      ))}
    </ul>
  );
}
