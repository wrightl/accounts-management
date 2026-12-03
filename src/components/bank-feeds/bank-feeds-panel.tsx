"use client";

import { Landmark, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { disconnectBankFeedAction } from "@/actions/bank-feeds";
import { SyncNowButton } from "@/components/bank-feeds/sync-now-button";
import { useBankConnect } from "@/components/bank-feeds/use-bank-connect";
import { DisplayDate } from "@/components/date-format-provider";
import { useAlert } from "@/components/ui/alert-dialog";
import { Button, buttonClasses } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { FieldError } from "@/components/ui/form";

export interface BankFeedConnectionView {
  id: string;
  institutionName: string | null;
  status: "active" | "reauth_required" | "error" | "revoked";
  consentExpiresAt: string | null;
  /** Whole days until consent must be reconfirmed, worked out on the server. */
  consentDaysLeft: number | null;
  lastSyncedAt: string | null;
  lastErrorMessage: string | null;
  /** CONSENT_EXPIRED when the 90-day consent ran out, else the provider's code. */
  lastErrorCode: string | null;
  syncing: boolean;
  /** Rows the most recent sync added; null before the first one finishes. */
  lastInserted: number | null;
  accounts: { id: string; name: string; mask: string | null; feedStartDate: string | null }[];
}

/** Reconfirm when consent has two weeks or less left. */
const RECONFIRM_DAYS = 14;
/** How often to check on a first import while it runs. */
const POLL_MS = 4000;

function ConnectionCard({ connection, highlighted }: { connection: BankFeedConnectionView; highlighted: boolean }) {
  const router = useRouter();
  const { confirm } = useAlert();
  const { connect, pending: connecting, error: connectError } = useBankConnect();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const busy = pending || connecting;
  const name = connection.institutionName ?? "Your bank";

  const needsReconfirm =
    connection.status === "reauth_required" ||
    (connection.consentDaysLeft !== null && connection.consentDaysLeft <= RECONFIRM_DAYS);

  async function disconnect() {
    const ok = await confirm({
      title: `Disconnect ${name}`,
      message:
        "Alfa stops reading transactions from this bank. Everything already imported stays, and you can upload CSV statements again.",
      confirmLabel: "Disconnect",
      variant: "destructive",
    });
    if (!ok) return;
    setError(null);
    startTransition(async () => {
      const result = await disconnectBankFeedAction(connection.id);
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  }

  return (
    <Card
      id={`connection-${connection.id}`}
      className={highlighted ? "space-y-4 scroll-mt-24 ring-2 ring-brand" : "space-y-4 scroll-mt-24"}
    >
      <div>
        <h2 className="font-display text-lg font-semibold">{name}</h2>
        <div className="mt-1 space-y-1 text-sm text-muted">
          {connection.syncing ? (
            <p className="flex items-center gap-2 text-foreground">
              <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Importing your transactions. This can take a few minutes for a long history.
            </p>
          ) : connection.lastSyncedAt ? (
            <p>
              Last updated <DisplayDate value={new Date(connection.lastSyncedAt)} withTime />
              {connection.lastInserted !== null ? ` (${connection.lastInserted} new)` : ""}.
            </p>
          ) : (
            <p>Not updated yet.</p>
          )}
          {connection.consentExpiresAt ? (
            <p>
              Your bank asks you to reconfirm access every 90 days. Next due{" "}
              <DisplayDate value={new Date(connection.consentExpiresAt)} />
              {connection.consentDaysLeft !== null && connection.consentDaysLeft <= RECONFIRM_DAYS ? (
                <strong> ({connection.consentDaysLeft} days left)</strong>
              ) : null}
              .
            </p>
          ) : null}
        </div>
      </div>

      {connection.status === "reauth_required" ? (
        <Callout tone="warning">
          {connection.lastErrorCode === "CONSENT_EXPIRED"
            ? `Alfa's 90-day access to ${name} has run out, so no new transactions are arriving. Reconfirm to start them again. Nothing already imported is lost.`
            : `${name} needs you to sign in again before Alfa can fetch new transactions. Nothing already imported is lost.`}
        </Callout>
      ) : connection.status === "error" ? (
        <Callout tone="danger">
          Alfa couldn&apos;t update from {name}
          {connection.lastErrorMessage ? `: ${connection.lastErrorMessage}` : "."} Contact support if this keeps
          happening.
        </Callout>
      ) : null}

      {connection.accounts.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border text-sm">
          {connection.accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3">
              <span className="font-medium">
                {a.name}
                {a.mask ? <span className="text-muted"> ending {a.mask}</span> : null}
              </span>
              <span className="text-muted">
                {a.feedStartDate ? (
                  <>
                    From <DisplayDate value={a.feedStartDate} />
                  </>
                ) : (
                  "All available history"
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <Callout tone="info">No accounts are linked yet, so nothing is being imported.</Callout>
      )}

      <div className="flex flex-wrap gap-2">
        {needsReconfirm ? (
          <Button type="button" disabled={busy} onClick={() => connect(connection.id)}>
            <Landmark className="h-4 w-4" />
            {connecting
              ? "Opening…"
              : connection.status === "reauth_required" && connection.lastErrorCode !== "CONSENT_EXPIRED"
                ? "Sign in again"
                : "Reconfirm access"}
          </Button>
        ) : null}
        {connection.status !== "reauth_required" && connection.accounts.length > 0 ? (
          <SyncNowButton connectionId={connection.id} disabled={busy || connection.syncing} />
        ) : null}
        <Link href={`/settings/bank-feeds/${connection.id}`} className={buttonClasses("ghost")}>
          Choose accounts
        </Link>
        <Button type="button" variant="ghost" disabled={busy} onClick={disconnect}>
          Disconnect
        </Button>
      </div>
      <FieldError>{error ?? connectError}</FieldError>
    </Card>
  );
}

export function BankFeedsPanel({
  connections,
  environment,
  reconfirmed,
  highlightId,
}: {
  connections: BankFeedConnectionView[];
  environment: "sandbox" | "production";
  reconfirmed: boolean;
  /** A connection a reminder linked to, to bring into view. */
  highlightId: string | null;
}) {
  const router = useRouter();
  const { connect, pending, error } = useBankConnect();
  const syncing = connections.some((c) => c.syncing);

  // Bring the connection a reminder linked to into view.
  useEffect(() => {
    if (highlightId) document.getElementById(`connection-${highlightId}`)?.scrollIntoView({ block: "start" });
  }, [highlightId]);

  // Refresh while a first import runs, so progress shows without a reload.
  useEffect(() => {
    if (!syncing) return;
    const timer = window.setInterval(() => router.refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [syncing, router]);

  return (
    <div className="max-w-2xl space-y-4">
      {reconfirmed ? <Callout tone="success">Thanks. Your bank feed will keep updating.</Callout> : null}
      {environment === "sandbox" ? (
        <Callout tone="info">
          This server uses Plaid&apos;s sandbox. Pick a test bank in Plaid and sign in with Plaid&apos;s test
          details, not your real bank login.
        </Callout>
      ) : null}

      {connections.map((c) => (
        <ConnectionCard key={c.id} connection={c} highlighted={c.id === highlightId} />
      ))}

      <Card className="space-y-3">
        <div>
          <h2 className="font-display text-lg font-semibold">
            {connections.length ? "Connect another bank" : "Connect your bank"}
          </h2>
          <p className="mt-1 text-sm text-muted">
            Alfa uses Plaid, which is authorised by the Financial Conduct Authority, to read your transactions each
            day. You sign in on your bank&apos;s own site or app. Alfa never sees your banking password and
            can&apos;t move money.
          </p>
        </div>
        <Button type="button" disabled={pending} onClick={() => connect()}>
          <Landmark className="h-4 w-4" />
          {pending ? "Opening…" : "Connect your bank"}
        </Button>
        <FieldError>{error}</FieldError>
      </Card>
    </div>
  );
}
