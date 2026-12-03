import Link from "next/link";
import { DisplayDate } from "@/components/date-format-provider";
import { Callout } from "@/components/ui/callout";
import { SyncNowButton } from "@/components/bank-feeds/sync-now-button";

/** A line on Transactions about the company's bank feeds, or an offer to connect one. */
export function BankFeedsStatus({
  connected,
  needsAttention,
  lastSyncedAt,
}: {
  connected: number;
  needsAttention: boolean;
  /** The least recently updated feed, so the line never overstates how fresh things are. */
  lastSyncedAt: string | null;
}) {
  const manage = (
    <Link href="/settings/bank-feeds" className="text-foreground underline underline-offset-2 hover:no-underline">
      {connected ? "Manage bank feeds" : "Connect your bank"}
    </Link>
  );

  if (needsAttention) {
    return (
      <Callout tone="warning" className="mb-4">
        A bank feed needs your attention before it can fetch new transactions. {manage}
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
      {connected ? <SyncNowButton /> : null}
    </div>
  );
}
