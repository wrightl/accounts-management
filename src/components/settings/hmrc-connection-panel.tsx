"use client";

import { Landmark, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { connectHmrc, disconnectHmrcAction, syncVatObligationsAction } from "@/actions/hmrc";
import { DisplayDate } from "@/components/date-format-provider";
import { useAlert } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Callout, type CalloutTone } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { FieldError } from "@/components/ui/form";

/** What happened on the way back from HMRC, as /api/hmrc/callback reports it. */
export type HmrcOutcome = "connected" | "denied" | "expired" | "failed" | "forbidden" | "unavailable";

const OUTCOME_COPY: Record<HmrcOutcome, { tone: CalloutTone; text: string }> = {
  connected: { tone: "success", text: "Connected to HMRC." },
  denied: { tone: "warning", text: "You chose not to give Alfa access on HMRC's site, so nothing changed." },
  expired: { tone: "warning", text: "That HMRC sign-in expired or was started elsewhere. Try connecting again." },
  failed: { tone: "danger", text: "HMRC didn't complete the connection. Try again in a few minutes." },
  forbidden: { tone: "danger", text: "Only an admin of this company can connect it to HMRC." },
  unavailable: { tone: "warning", text: "The HMRC connection isn't available on this server yet." },
};

export function HmrcConnectionPanel({
  environment,
  connected,
  connectedAt,
  grantExpiresAt,
  lastUsedAt,
  daysLeft,
  outcome,
  vatRegistered,
  vatSyncedAt,
  openVatPeriods,
  incomeTax = false,
  needsIncomeTaxReconnect = false,
}: {
  environment: "sandbox" | "production";
  connected: boolean;
  connectedAt: string | null;
  grantExpiresAt: string | null;
  lastUsedAt: string | null;
  /** Whole days until access runs out, worked out on the server. */
  daysLeft: number | null;
  outcome: HmrcOutcome | null;
  vatRegistered: boolean;
  /** When VAT periods were last fetched over this connection; null if never. */
  vatSyncedAt: string | null;
  openVatPeriods: Array<{ periodStart: string; periodEnd: string; dueDate: string }>;
  /** A sole trader here asks HMRC for Income Tax as well as VAT. */
  incomeTax?: boolean;
  /** Connected before Income Tax was switched on, so HMRC hasn't granted it yet. */
  needsIncomeTaxReconnect?: boolean;
}) {
  const router = useRouter();
  const { confirm } = useAlert();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function connect() {
    setError(null);
    startTransition(async () => {
      const result = await connectHmrc();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      window.location.assign(result.url);
    });
  }

  function syncVat() {
    setError(null);
    startTransition(async () => {
      const result = await syncVatObligationsAction();
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  }

  async function disconnect() {
    const ok = await confirm({
      title: "Disconnect from HMRC",
      message:
        "Alfa forgets its access and can't file for this company until an admin connects again. You can also remove Alfa from your HMRC online account.",
      confirmLabel: "Disconnect",
      variant: "destructive",
    });
    if (!ok) return;
    setError(null);
    startTransition(async () => {
      const result = await disconnectHmrcAction();
      if (!result.ok) setError(result.error);
      else router.replace("/settings/hmrc");
    });
  }

  return (
    <div className="max-w-2xl space-y-4">
      {outcome ? <Callout tone={OUTCOME_COPY[outcome].tone}>{OUTCOME_COPY[outcome].text}</Callout> : null}
      {needsIncomeTaxReconnect ? (
        <Callout tone="warning">
          Alfa can now do Making Tax Digital for Income Tax. Connect again and agree to let Alfa see your Income Tax as
          well as your VAT.
        </Callout>
      ) : null}
      {environment === "sandbox" ? (
        <Callout tone="info">
          This server uses HMRC&apos;s sandbox. Sign in on HMRC&apos;s site with a sandbox test user, not a real
          Government Gateway account.
        </Callout>
      ) : null}
      <Card className="space-y-4">
        <div>
          <h2 className="font-display text-lg font-semibold">{connected ? "Connected" : "Not connected"}</h2>
          {connected ? (
            <div className="mt-1 space-y-1 text-sm text-muted">
              <p>
                Connected on <DisplayDate value={connectedAt ? new Date(connectedAt) : null} />.
                {lastUsedAt ? (
                  <>
                    {" "}
                    Last used <DisplayDate value={new Date(lastUsedAt)} withTime />.
                  </>
                ) : null}
              </p>
              <p>
                HMRC gives access for 18 months. It runs out on{" "}
                <DisplayDate value={grantExpiresAt ? new Date(grantExpiresAt) : null} />
                {daysLeft !== null && daysLeft <= 30 ? <strong> ({daysLeft} days left): connect again before then.</strong> : "."}
              </p>
            </div>
          ) : (
            <p className="mt-1 text-sm text-muted">
              You&apos;ll sign in on HMRC&apos;s site with your Government Gateway account and agree to let Alfa see and
              file your {incomeTax ? "VAT returns and Income Tax updates" : "VAT returns"}. Alfa never sees your HMRC password, and nothing is sent to HMRC until you choose
              to submit a return.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={connect}>
            <Landmark className="h-4 w-4" />
            {pending ? "Opening HMRC…" : connected ? "Connect again" : "Connect to HMRC"}
          </Button>
          {connected ? (
            <Button type="button" variant="ghost" disabled={pending} onClick={disconnect}>
              Disconnect
            </Button>
          ) : null}
        </div>
        <FieldError>{error}</FieldError>
      </Card>
      {connected && vatRegistered ? (
        <Card className="space-y-3">
          <div>
            <h2 className="font-display text-lg font-semibold">VAT periods</h2>
            <p className="mt-1 text-sm text-muted">
              {vatSyncedAt ? (
                <>
                  Last checked with HMRC <DisplayDate value={new Date(vatSyncedAt)} withTime />. Alfa checks
                  every day, and Deadlines uses HMRC&apos;s periods and due dates.
                </>
              ) : (
                "Alfa hasn't fetched your VAT periods from HMRC yet. It checks every day, or you can check now."
              )}
            </p>
          </div>
          {vatSyncedAt ? (
            openVatPeriods.length ? (
              <ul className="space-y-1 text-sm">
                {openVatPeriods.map((p) => (
                  <li key={`${p.periodStart}:${p.periodEnd}`}>
                    <DisplayDate value={p.periodStart} /> to <DisplayDate value={p.periodEnd} />, due{" "}
                    <DisplayDate value={p.dueDate} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">HMRC has no VAT returns waiting from you.</p>
            )
          ) : null}
          <Button type="button" variant="ghost" disabled={pending} onClick={syncVat}>
            <RefreshCw className="h-4 w-4" />
            {pending ? "Checking…" : "Check with HMRC now"}
          </Button>
        </Card>
      ) : null}
    </div>
  );
}
