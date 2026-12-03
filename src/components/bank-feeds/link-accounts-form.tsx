"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { linkBankFeedAccountsAction } from "@/actions/bank-feeds";
import { DisplayDate } from "@/components/date-format-provider";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldError, Input, Label, Select } from "@/components/ui/form";

export interface FeedAccountView {
  externalAccountId: string;
  name: string;
  mask: string | null;
  subtype: string | null;
  currency: string | null;
  linkedBankAccountId: string | null;
}

export interface AlfaAccountView {
  id: string;
  name: string;
  provider: string;
  linkedElsewhere: boolean;
  defaultFeedStartDate: string | null;
}

const NEW = "new";
const SKIP = "skip";

interface Row {
  target: string;
  /** yyyy-mm-dd, or "" for all the history the bank gives. */
  from: string;
}

function initialRows(
  feedAccounts: FeedAccountView[],
  alfaAccounts: AlfaAccountView[],
  bankProvider: string,
): Record<string, Row> {
  const rows: Record<string, Row> = {};
  const taken = new Set(feedAccounts.map((a) => a.linkedBankAccountId).filter(Boolean));
  for (const account of feedAccounts) {
    if (account.linkedBankAccountId) {
      const alfa = alfaAccounts.find((a) => a.id === account.linkedBankAccountId);
      rows[account.externalAccountId] = { target: account.linkedBankAccountId, from: alfa?.defaultFeedStartDate ?? "" };
      continue;
    }
    // Suggest the CSV account for the same bank, once, for the first account at it.
    const match = alfaAccounts.find((a) => a.provider === bankProvider && !a.linkedElsewhere && !taken.has(a.id));
    if (match) {
      taken.add(match.id);
      rows[account.externalAccountId] = { target: match.id, from: match.defaultFeedStartDate ?? "" };
    } else {
      rows[account.externalAccountId] = { target: account.currency && account.currency !== "GBP" ? SKIP : NEW, from: "" };
    }
  }
  return rows;
}

export function LinkAccountsForm({
  connectionId,
  institutionName,
  bankProvider,
  feedAccounts,
  alfaAccounts,
}: {
  connectionId: string;
  institutionName: string;
  /** Alfa's slug for this bank, to suggest the CSV account it already has. */
  bankProvider: string;
  feedAccounts: FeedAccountView[];
  alfaAccounts: AlfaAccountView[];
}) {
  const router = useRouter();
  const [rows, setRows] = useState(() => initialRows(feedAccounts, alfaAccounts, bankProvider));
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function update(externalAccountId: string, target: string) {
    const alfa = alfaAccounts.find((a) => a.id === target);
    setRows((prev) => ({ ...prev, [externalAccountId]: { target, from: alfa?.defaultFeedStartDate ?? "" } }));
  }

  function submit() {
    setError(null);
    const choices = feedAccounts.map((a) => {
      const row = rows[a.externalAccountId]!;
      const target = row.target === NEW || row.target === SKIP ? row.target : { bankAccountId: row.target };
      return { externalAccountId: a.externalAccountId, target, feedStartDate: row.from || null };
    });
    startTransition(async () => {
      const result = await linkBankFeedAccountsAction(connectionId, choices);
      if (!result.ok) setError(result.error);
      else router.push("/settings/bank-feeds");
    });
  }

  const chosen = new Set(Object.values(rows).map((r) => r.target));

  return (
    <div className="max-w-2xl space-y-4">
      {feedAccounts.map((account) => {
        const row = rows[account.externalAccountId]!;
        const linkingExisting = row.target !== NEW && row.target !== SKIP;
        const alfa = alfaAccounts.find((a) => a.id === row.target);
        const selectId = `target-${account.externalAccountId}`;
        const fromId = `from-${account.externalAccountId}`;
        return (
          <Card key={account.externalAccountId} className="space-y-3">
            <div>
              <h2 className="font-display text-lg font-semibold">
                {account.name}
                {account.mask ? <span className="font-normal text-muted"> ending {account.mask}</span> : null}
              </h2>
              {account.currency && account.currency !== "GBP" ? (
                <p className="mt-1 text-sm text-muted">
                  This is a {account.currency} account. Alfa only imports pounds sterling transactions for now.
                </p>
              ) : null}
            </div>
            <div>
              <Label htmlFor={selectId}>Import into</Label>
              <Select
                id={selectId}
                value={row.target}
                onChange={(e) => update(account.externalAccountId, e.target.value)}
                options={[
                  { value: NEW, label: "A new bank account in Alfa" },
                  ...alfaAccounts.map((a) => ({
                    value: a.id,
                    label: a.linkedElsewhere ? `${a.name} (already linked to another bank)` : a.name,
                    disabled: a.linkedElsewhere || (chosen.has(a.id) && row.target !== a.id),
                  })),
                  { value: SKIP, label: "Don't import this account" },
                ]}
              />
            </div>
            {row.target !== SKIP ? (
              <div>
                <Label htmlFor={fromId}>Import transactions from</Label>
                <Input
                  id={fromId}
                  type="date"
                  value={row.from}
                  onChange={(e) =>
                    setRows((prev) => ({ ...prev, [account.externalAccountId]: { ...row, from: e.target.value } }))
                  }
                />
                <p className="mt-1 text-sm text-muted">
                  {linkingExisting && alfa?.defaultFeedStartDate ? (
                    <>
                      {alfa.name} already has transactions up to the day before{" "}
                      <DisplayDate value={alfa.defaultFeedStartDate} />, so the feed starts there to avoid
                      importing anything twice.
                    </>
                  ) : (
                    "Leave blank to import all the history your bank gives, usually 12 to 24 months."
                  )}
                </p>
              </div>
            ) : null}
          </Card>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={pending} onClick={submit}>
          {pending ? "Saving…" : `Start importing from ${institutionName}`}
        </Button>
      </div>
      <FieldError>{error}</FieldError>
    </div>
  );
}
