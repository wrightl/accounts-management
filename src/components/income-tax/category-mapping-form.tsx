"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveItsaCategoryMappingsAction } from "@/actions/income-tax";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/form";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export interface CategoryRow {
  category: string;
  line: string;
  disallowable: boolean;
  confirmed: boolean;
  /** Why Alfa's default needs checking; null when it is plain or already confirmed. */
  check: string | null;
}

/**
 * Where each Alfa expense category goes in a quarterly update (roadmap item
 * 19, PR 2). Saving confirms every row, flagged ones included.
 */
export function CategoryMappingForm({
  rows,
  lines,
  canEdit,
}: {
  rows: CategoryRow[];
  lines: Array<{ value: string; label: string }>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState(rows);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function update(index: number, patch: Partial<CategoryRow>) {
    setSaved(false);
    setValues((v) => v.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const result = await saveItsaCategoryMappingsAction(
        values.map((v) => ({ category: v.category, line: v.line, disallowable: v.disallowable })),
      );
      if (!result.ok) {
        setError(result.error ?? "Couldn't save.");
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <Table>
        <THead>
          <TR>
            <TH>Alfa category</TH>
            <TH>HMRC line</TH>
            <TH>Disallowable</TH>
          </TR>
        </THead>
        <TBody>
          {values.map((row, i) => (
            <TR key={row.category}>
              <TD className="align-top text-sm">
                <span className="font-medium">{row.category}</span>
                {!row.confirmed && row.check ? (
                  <span className="mt-1 block text-xs text-warning">{row.check}</span>
                ) : null}
              </TD>
              <TD className="align-top">
                <Select
                  aria-label={`HMRC line for ${row.category}`}
                  value={row.line}
                  options={lines}
                  disabled={!canEdit || pending}
                  onChange={(e) => update(i, { line: e.target.value })}
                />
              </TD>
              <TD className="align-top">
                <input
                  type="checkbox"
                  aria-label={`${row.category} is disallowable`}
                  checked={row.disallowable}
                  disabled={!canEdit || pending}
                  onChange={(e) => update(i, { disallowable: e.target.checked })}
                />
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <Button type="button" disabled={pending} onClick={save}>
            {pending ? "Saving…" : "Save and confirm"}
          </Button>
          {saved ? <span className="text-sm text-muted">Saved.</span> : null}
        </div>
      ) : null}
      <FieldError>{error}</FieldError>
    </div>
  );
}
