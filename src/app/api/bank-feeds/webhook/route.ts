import { NextResponse, after } from "next/server";
import { isUuid } from "@/lib/labels/params";
import { clientIp, hitRateLimit } from "@/lib/rate-limit";
import { bankFeedProvider, bankFeedsEnabled } from "@/lib/bank/feeds/config";
import { syncBankConnection } from "@/lib/bank/feeds/sync";
import { BankFeedError } from "@/lib/bank/feeds/types";
import { handleBankFeedWebhook } from "@/lib/bank/feeds/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Plaid sends a handful per connection a day; this only stops floods of unsigned junk. */
const RATE_LIMIT = { limit: 300, windowSeconds: 60 };

/**
 * Plaid's webhooks for bank feeds: new transactions ready, a login needing
 * repair, consent about to run out. Public, but nothing is done until the
 * signature checks out. Answers quickly and syncs afterwards, since Plaid
 * retries anything that isn't a prompt 200.
 */
export async function POST(request: Request) {
  if (!bankFeedsEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const ip = clientIp(request.headers);
  if (ip) {
    const limited = await hitRateLimit(`bank-feeds-webhook:${ip}`, RATE_LIMIT);
    if (!limited.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const companyId = new URL(request.url).searchParams.get("company") ?? "";
  if (!isUuid(companyId)) return NextResponse.json({ error: "Unknown company" }, { status: 400 });

  const rawBody = await request.text();
  const provider = bankFeedProvider();
  let event;
  try {
    event = await provider.parseWebhook(rawBody, request.headers);
  } catch (err) {
    if (err instanceof BankFeedError) {
      console.warn(JSON.stringify({ level: "warn", msg: "bank_feed_webhook_rejected", error: err.message }));
      return NextResponse.json({ error: "Unverified" }, { status: 401 });
    }
    throw err;
  }

  const outcome = await handleBankFeedWebhook({ companyId, provider, event });
  if (outcome.action === "sync") {
    const { connectionId } = outcome;
    after(async () => {
      try {
        await syncBankConnection({ companyId, connectionId, trigger: "webhook", provider });
      } catch (err) {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "bank_feed_webhook_sync_failed",
            connectionId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    });
  }
  return NextResponse.json({ received: true });
}
