"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { importTrialBalance, invoicesOwedAtAction, previewTrialBalance } from "@/actions/trial-balance";
import type { OpeningBalanceLineKind } from "@/db/schema";
import { DisplayDate } from "@/components/date-format-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { cardClasses } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-store";
import { formatGBP } from "@/lib/money";
import {
  OPENING_LINE_KINDS,
  summariseTrialBalance,
  type TrialBalanceContext,
  type TrialBalanceLine,
} from "@/lib/opening-balances/trial-balance";

const amount = (pence: number) => (pence ? formatGBP(pence) : "");

/** Upload a trial balance, check what each line goes to, then save it as the opening position. */
export function TrialBalanceImport({ suggestedAsAt, today }: { suggestedAsAt: string; today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [lines, setLines] = useState<TrialBalanceLine[] | null>(null);
  const [context, setContext] = useState<TrialBalanceContext>({ bankAccounts: [], directors: [] });
  const [currentAsAt, setCurrentAsAt] = useState<string | null>(null);
  const [asAt, setAsAt] = useState(suggestedAsAt);
  const [owedPence, setOwedPence] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const summary = useMemo(() => (lines ? summariseTrialBalance(lines) : null), [lines]);

  useEffect(() => {
    if (!lines || !/^\d{4}-\d{2}-\d{2}$/.test(asAt)) return;
    let current = true;
    invoicesOwedAtAction(asAt).then((r) => {
      if (current) setOwedPence(r.ok ? r.pence : null);
    });
    return () => {
      current = false;
    };
  }, [asAt, lines]);

  function preview(selected: File | undefined) {
    setFile(selected ?? null);
    setLines(null);
    setError(null);
    if (!selected) return;
    const form = new FormData();
    form.set("csv", selected);
    startTransition(async () => {
      const result = await previewTrialBalance(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLines(result.lines);
      setContext(result.context);
      setCurrentAsAt(result.currentAsAt);
      if (result.asAtInFile) setAsAt(result.asAtInFile);
    });
  }

  function update(row: number, change: Partial<TrialBalanceLine>) {
    setLines((all) => all?.map((l) => (l.row === row ? { ...l, ...change } : l)) ?? null);
  }

  function save() {
    if (!file || !lines) return;
    setError(null);
    const form = new FormData();
    form.set("csv", file);
    form.set("asAt", asAt);
    form.set(
      "choices",
      JSON.stringify(lines.map((l) => ({ row: l.row, kind: l.kind, bankAccountId: l.bankAccountId, directorUserId: l.directorUserId }))),
    );
    startTransition(async () => {
      const result = await importTrialBalance(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast("Opening balances saved from the trial balance.");
      router.push("/reserves#opening-balances");
    });
  }

  const directorName = (id: string) => context.directors.find((d) => d.id === id)?.name ?? "Director";
  const bankName = (id: string) => context.bankAccounts.find((b) => b.id === id)?.name ?? "Bank account";

  return (
    <div className="mt-6 space-y-6">
      <div>
        <Label htmlFor="trial-balance-csv">Trial balance CSV (up to 2 MB)</Label>
        <input
          id="trial-balance-csv"
          type="file"
          accept=".csv,text/csv"
          disabled={pending}
          aria-describedby={error ? "trial-balance-error" : undefined}
          onChange={(e) => preview(e.target.files?.[0])}
        />
        <p className="mt-2 max-w-2xl text-sm text-muted">
          In Xero or QuickBooks, run the Trial Balance report for the day before your start date and
          export it as a CSV. Debit and Credit columns are read as they come.
        </p>
      </div>

      {error ? (
        <p id="trial-balance-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {lines && summary ? (
        <>
          <div className="max-w-xs">
            <Label htmlFor="trial-balance-as-at">The trial balance is at the end of</Label>
            <Input
              id="trial-balance-as-at"
              type="date"
              value={asAt}
              max={today}
              onChange={(e) => setAsAt(e.target.value)}
            />
            <p className="mt-1 text-sm text-muted">The last day of a financial year, before your records start.</p>
          </div>

          {currentAsAt ? (
            <Callout tone="warning" className="max-w-2xl">
              Saving replaces the opening balances already set for <DisplayDate value={currentAsAt} />.
            </Callout>
          ) : null}

          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH>Account</TH>
                  <TH className="text-right">Debit</TH>
                  <TH className="text-right">Credit</TH>
                  <TH>Goes to</TH>
                </TR>
              </THead>
              <TBody>
                {lines.map((line) => (
                  <TR key={line.row}>
                    <TD>
                      {line.accountName}
                      {line.accountCode ? <span className="ml-2 text-muted">{line.accountCode}</span> : null}
                    </TD>
                    <TD className="text-right tabular-nums">{amount(line.debitPence)}</TD>
                    <TD className="text-right tabular-nums">{amount(line.creditPence)}</TD>
                    <TD>
                      <div className="flex flex-wrap gap-2">
                        <Select
                          aria-label={`What ${line.accountName} is`}
                          value={line.kind}
                          onChange={(e) =>
                            update(line.row, {
                              kind: e.target.value as OpeningBalanceLineKind,
                              bankAccountId: null,
                              directorUserId: null,
                            })
                          }
                        >
                          {OPENING_LINE_KINDS.map((k) => (
                            <option key={k.kind} value={k.kind}>
                              {k.label}
                            </option>
                          ))}
                        </Select>
                        {line.kind === "bank" ? (
                          <Select
                            aria-label={`Bank account for ${line.accountName}`}
                            value={line.bankAccountId ?? ""}
                            onChange={(e) => update(line.row, { bankAccountId: e.target.value || null })}
                          >
                            <option value="">Choose the account</option>
                            {context.bankAccounts.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                        {line.kind === "director_loan" ? (
                          <Select
                            aria-label={`Director for ${line.accountName}`}
                            value={line.directorUserId ?? ""}
                            onChange={(e) => update(line.row, { directorUserId: e.target.value || null })}
                          >
                            <option value="">Choose the director</option>
                            {context.directors.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                      </div>
                    </TD>
                  </TR>
                ))}
                <TR>
                  <TD className="font-medium">Total</TD>
                  <TD className="text-right font-medium tabular-nums">{formatGBP(summary.debitPence)}</TD>
                  <TD className="text-right font-medium tabular-nums">{formatGBP(summary.creditPence)}</TD>
                  <TD>{summary.balanced ? "Balances" : "Doesn't balance"}</TD>
                </TR>
              </TBody>
            </Table>
          </div>

          <section className={cardClasses("max-w-2xl")} aria-labelledby="trial-balance-sets">
            <h2 id="trial-balance-sets" className="font-display text-lg font-semibold">
              What Alfa will set
            </h2>
            <ul className="mt-2 space-y-1 text-sm">
              <li>Retained earnings: {formatGBP(summary.reservesPence)}</li>
              {summary.directorBalances.map((d) => (
                <li key={d.userId}>
                  {directorName(d.userId)}&apos;s loan:{" "}
                  {d.pence >= 0 ? `company owes ${formatGBP(d.pence)}` : `owes the company ${formatGBP(-d.pence)}`}
                </li>
              ))}
              {summary.bankBalances.map((b) => (
                <li key={b.bankAccountId}>
                  {bankName(b.bankAccountId)}: {formatGBP(b.pence)}
                </li>
              ))}
              <li className="text-muted">Every other line is kept for your accountant in the year-end pack.</li>
            </ul>
            {summary.unplaced.length > 0 ? (
              <p className="mt-3 text-sm text-muted">
                Not counted in retained earnings: {summary.unplaced.map((l) => l.accountName).join(", ")}. If
                any of these is an income, an expense or dividends paid, change it above so the reserves
                are right.
              </p>
            ) : null}
            {owedPence != null && summary.debtorsPence !== owedPence ? (
              <p className="mt-3 text-sm text-muted">
                The trial balance says customers owed {formatGBP(summary.debtorsPence)}. Your invoices in
                Alfa, less payments, come to {formatGBP(owedPence)} at that date. Import any unpaid
                invoices from before your start date so the two agree.
              </p>
            ) : null}
          </section>

          {!summary.balanced ? (
            <Callout tone="danger" className="max-w-2xl">
              The debits and credits don&apos;t add up to the same total. Check the export is the whole
              trial balance.
            </Callout>
          ) : null}
          {summary.unassigned.length > 0 ? (
            <Callout tone="warning" className="max-w-2xl">
              Choose the bank account or director for: {summary.unassigned.map((l) => l.accountName).join(", ")}.
            </Callout>
          ) : null}

          <Button
            type="button"
            disabled={pending || !summary.balanced || summary.unassigned.length > 0}
            onClick={save}
          >
            Save opening balances
          </Button>
        </>
      ) : null}
    </div>
  );
}
