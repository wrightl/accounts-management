import "server-only";
import { serverEnv } from "@/env";
import { secretBoxConfigured } from "@/lib/crypto/secret-box";
import { PlaidProvider } from "@/lib/bank/feeds/plaid";
import type { BankFeedProvider, BankFeedProviderId } from "@/lib/bank/feeds/types";

/**
 * Whether companies can connect live bank feeds: switched on, with Plaid
 * credentials and an encryption key for access tokens. Until then nothing
 * about bank feeds is shown.
 */
export function bankFeedsEnabled(): boolean {
  const env = serverEnv();
  return (
    env.BANK_FEEDS_ENABLED === "true" &&
    Boolean(env.PLAID_CLIENT_ID) &&
    Boolean(env.PLAID_SECRET) &&
    secretBoxConfigured()
  );
}

/** The provider client for stored connections and new ones. */
export function bankFeedProvider(id: BankFeedProviderId = "plaid"): BankFeedProvider {
  switch (id) {
    case "plaid": {
      const env = serverEnv();
      if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET) {
        throw new Error("PLAID_CLIENT_ID and PLAID_SECRET must be set for bank feeds");
      }
      return new PlaidProvider({
        environment: env.PLAID_ENV,
        clientId: env.PLAID_CLIENT_ID,
        secret: env.PLAID_SECRET,
      });
    }
  }
}
