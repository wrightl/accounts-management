import type { ParsedBankRow } from "@/lib/bank/types";

/**
 * Live bank feeds through an Open Banking aggregator, which holds the FCA
 * licence. Everything provider-specific sits behind {@link BankFeedProvider},
 * so moving aggregator, or running two, doesn't touch sync or ingest.
 */

export type BankFeedProviderId = "plaid";

/** How the browser starts the bank's consent journey. */
export type ConnectStart =
  /** Open Plaid Link in the browser with this token. */
  { kind: "plaid_link"; linkToken: string; expiresAt: string };

export interface StartConnectionInput {
  /**
   * A stable id for the person connecting, such as Alfa's user id. Never an
   * email address or anything else that identifies them outside Alfa.
   */
  clientUserId: string;
  /** Where the bank sends the person back to after an OAuth hand-off. */
  redirectUri: string;
  /** Where the provider posts webhooks for this connection, if Alfa takes them. */
  webhookUrl?: string;
  /**
   * The credentials of an existing connection to reconfirm or repair, rather
   * than make a new one (Plaid's update mode).
   */
  credentials?: string;
}

/** What the provider hands back once the person has given consent. */
export interface CompletedConnection {
  /** Secret: sealed before it's stored and never sent to the browser. */
  credentials: string;
  /** The provider's id for the connection, e.g. Plaid's item_id. */
  externalId: string;
}

export interface FeedAccount {
  externalAccountId: string;
  name: string;
  /** Last digits of the account number, when the bank gives them. */
  mask: string | null;
  type: string | null;
  subtype: string | null;
  currency: string | null;
}

export interface ConnectionDetails {
  externalId: string;
  institutionId: string | null;
  institutionName: string | null;
  /** When consent must be reconfirmed; null when the provider doesn't say. */
  consentExpiresAt: Date | null;
  accounts: FeedAccount[];
}

export interface FeedTransaction {
  externalAccountId: string;
  /** Pending transactions are never imported: they change or vanish once booked. */
  pending: boolean;
  row: ParsedBankRow;
}

/** One page of an incremental sync. */
export interface FeedSyncPage {
  added: FeedTransaction[];
  /** Transactions the bank has changed since they were sent. */
  modified: FeedTransaction[];
  /** Provider ids of transactions the bank has withdrawn. */
  removedIds: string[];
  /** Pass back to carry on from here. Only persist it once every page is in. */
  nextCursor: string;
  hasMore: boolean;
}

/** What a provider webhook means for Alfa, once its signature has been checked. */
export interface FeedWebhookEvent {
  /** The provider's id for the connection it's about, e.g. Plaid's item_id. */
  externalId: string | null;
  kind:
    /** New or changed transactions are ready: sync this connection. */
    | "sync_available"
    /** The person must sign in again or reconfirm before syncs work. */
    | "reauth"
    /** Consent runs out soon; consentExpiresAt says when, if known. */
    | "consent_expiring"
    /** The login works again after a reauth. */
    | "repaired"
    /** Nothing Alfa acts on. */
    | "ignored";
  /** The provider's own name for the event, for logs. */
  code: string;
  consentExpiresAt?: Date | null;
}

export interface BankFeedProvider {
  readonly id: BankFeedProviderId;
  startConnection(input: StartConnectionInput): Promise<ConnectStart>;
  /** Swap what the browser got back (Plaid's public_token) for long-lived credentials. */
  completeConnection(token: string): Promise<CompletedConnection>;
  getConnection(credentials: string): Promise<ConnectionDetails>;
  /** Changes since `cursor`, or the full history the bank allows when it's null. */
  syncTransactions(credentials: string, cursor: string | null): Promise<FeedSyncPage>;
  /** Withdraw consent at the provider so no more data can be read. */
  disconnect(credentials: string): Promise<void>;
  /**
   * Check a webhook really came from the provider and say what it means.
   * Throws a BankFeedError (kind "fatal") when it can't be verified.
   */
  parseWebhook(rawBody: string, headers: Headers): Promise<FeedWebhookEvent>;
}

/**
 * What a provider failure means for the connection:
 *   - `reauth`: the person must sign in to the bank again or reconfirm consent.
 *   - `retry`: temporary (bank down, rate limited); try again later.
 *   - `restart`: the data changed mid-sync; start again from the saved cursor.
 *   - `gone`: the provider no longer knows the connection.
 *   - `fatal`: a bug or misconfiguration; needs a person to look.
 */
export type BankFeedErrorKind = "reauth" | "retry" | "restart" | "gone" | "fatal";

export class BankFeedError extends Error {
  constructor(
    message: string,
    readonly kind: BankFeedErrorKind,
    /** The provider's error code, e.g. "ITEM_LOGIN_REQUIRED". */
    readonly code: string | null,
    /** The provider's request id, for support tickets. */
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = "BankFeedError";
  }
}
