import Link from "next/link";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { SyncNowButton } from "@/components/bank-feeds/sync-now-button";

/** A line on Transactions about the company's bank feeds, or an offer to connect one. */
export function BankFeedsStatus({
  canManage = true,
  connected,
  needsAttention,
  lastSyncedAt,
}: {
  /** False for people with read-only access: they see the status but get no links or buttons. */
  canManage?: boolean;
  connected: number;
  needsAttention: boolean;
  /** The least recently updated feed, so the line never overstates how fresh things are. */
  lastSyncedAt: string | null;
}) {
  const manage = !canManage ? null : (
    <Link href="/settings/bank-feeds" className="text-foreground underline underline-offset-2 hover:no-underline">
      {connected ? "Manage bank feeds" : "Connect your bank"}
    </Link>
  );

  if (needsAttention) {
    return (
      <Callout tone="warning" className="mb-4">
        {canManage
          ? <>A bank feed needs your attention before it can fetch new transactions. {manage}</>
          : "A bank feed has stopped fetching new transactions until someone at the company reconnects it, so recent payments may be missing."}
      </Callout>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      <p>
      {connected ? (
        <>
          {lastSyncedAt ? (
            <>
              Bank feed last updated <DisplayDate value={new Date(lastSyncedAt)} withTime />.{" "}
            </>
          ) : (
            "Your bank feed is importing its first transactions. "
          )}
          {manage}
        </>
      ) : (
        <>Stop downloading CSV statements: {manage} and new transactions arrive each day.</>
      )}
      </p>
      {connected && canManage ? <SyncNowButton /> : null}
    </div>
  );
}
