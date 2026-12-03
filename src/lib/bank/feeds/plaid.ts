import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import type { ParsedBankRow } from "@/lib/bank/types";
import {
  BankFeedError,
  type BankFeedErrorKind,
  type BankFeedProvider,
  type CompletedConnection,
  type ConnectionDetails,
  type ConnectStart,
  type FeedAccount,
  type FeedSyncPage,
  type FeedTransaction,
  type FeedWebhookEvent,
  type StartConnectionInput,
} from "@/lib/bank/feeds/types";

/**
 * Plaid's Transactions product for UK banks. Plaid is the FCA-regulated
 * party; Alfa calls its REST API with a client id and secret and keeps one
 * access token per bank login (an "item"). Plaid access tokens don't expire
 * or refresh: UK consent runs out instead, and Plaid's update mode renews it.
 *
 * Docs: https://plaid.com/docs/api/products/transactions/#transactionssync
 */

export type PlaidEnvironment = "sandbox" | "production";

const HOSTS: Record<PlaidEnvironment, string> = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};

/** Pinned so a Plaid release can't change response shapes under us. */
const PLAID_VERSION = "2020-09-14";
const TIMEOUT_MS = 30_000;
/** Plaid's maximum page size for /transactions/sync. */
const SYNC_PAGE_SIZE = 500;
/** Ask for as much history as UK banks give at first consent (up to 24 months). */
const DAYS_REQUESTED = 730;

export interface PlaidConfig {
  environment: PlaidEnvironment;
  clientId: string;
  secret: string;
}

// --- Response shapes (only the fields Alfa reads) ---------------------------

export interface PlaidAccount {
  account_id: string;
  name: string;
  official_name?: string | null;
  mask?: string | null;
  type?: string | null;
  subtype?: string | null;
  balances?: { iso_currency_code?: string | null; unofficial_currency_code?: string | null };
}

export interface PlaidItem {
  item_id: string;
  institution_id?: string | null;
  institution_name?: string | null;
  consent_expiration_time?: string | null;
}

export interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  /** Positive is money out of the account, negative is money in. */
  amount: number;
  iso_currency_code: string | null;
  unofficial_currency_code?: string | null;
  /** The date the transaction posted (or is expected to, while pending). */
  date: string;
  authorized_date?: string | null;
  name?: string | null;
  merchant_name?: string | null;
  original_description?: string | null;
  pending: boolean;
  pending_transaction_id?: string | null;
  payment_channel?: string | null;
  transaction_code?: string | null;
  payment_meta?: {
    reference?: string | null;
    payee?: string | null;
    payer?: string | null;
  } | null;
  counterparties?: { name?: string | null; type?: string | null }[] | null;
  personal_finance_category?: { primary?: string | null; detailed?: string | null } | null;
}

interface PlaidSyncResponse {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string; account_id?: string }[];
  next_cursor: string;
  has_more: boolean;
}

interface PlaidErrorBody {
  error_type?: string;
  error_code?: string;
  error_message?: string;
  display_message?: string | null;
  request_id?: string;
}

// --- Mapping ----------------------------------------------------------------

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Map a Plaid transaction to the row shape the CSV importers produce, so it
 * goes through the same ingest. Plaid's transaction_id becomes the external
 * id; Plaid signs amounts the other way to Alfa (positive is money out).
 * Plaid's own categories are kept in `raw` rather than becoming Alfa
 * spending categories, so Alfa's categorisation stays in charge.
 */
export function mapPlaidTransaction(tx: PlaidTransaction): FeedTransaction {
  const pence = Math.round(tx.amount * 100);
  const amountPence = pence === 0 ? 0 : -pence;
  const moneyIn = amountPence > 0;
  const currency = tx.iso_currency_code ?? tx.unofficial_currency_code ?? null;

  const counterparty =
    clean(tx.merchant_name) ??
    clean(tx.counterparties?.[0]?.name) ??
    clean(moneyIn ? tx.payment_meta?.payer : tx.payment_meta?.payee) ??
    clean(tx.name);

  const raw: Record<string, string> = { plaid_transaction_id: tx.transaction_id, plaid_account_id: tx.account_id };
  const extra: Record<string, string | null | undefined> = {
    name: tx.name,
    merchant_name: tx.merchant_name,
    original_description: tx.original_description,
    currency,
    authorized_date: tx.authorized_date,
    payment_channel: tx.payment_channel,
    transaction_code: tx.transaction_code,
    pending_transaction_id: tx.pending_transaction_id,
    category: tx.personal_finance_category?.primary,
    category_detailed: tx.personal_finance_category?.detailed,
  };
  for (const [key, value] of Object.entries(extra)) {
    const v = clean(value);
    if (v) raw[key] = v;
  }

  const row: ParsedBankRow = {
    externalId: tx.transaction_id,
    bookedAt: tx.date,
    amountPence,
    counterparty,
    reference: clean(tx.payment_meta?.reference),
    description: clean(tx.original_description) ?? clean(tx.name),
    spendingCategory: null,
    tags: [],
    raw,
  };
  if (currency?.toUpperCase() !== "GBP") row.skipReason = "non_gbp";

  return { externalAccountId: tx.account_id, pending: tx.pending, row };
}

export function mapPlaidAccount(account: PlaidAccount): FeedAccount {
  return {
    externalAccountId: account.account_id,
    name: clean(account.name) ?? clean(account.official_name) ?? "Bank account",
    mask: clean(account.mask),
    type: clean(account.type),
    subtype: clean(account.subtype),
    currency: clean(account.balances?.iso_currency_code) ?? clean(account.balances?.unofficial_currency_code),
  };
}

/** What a Plaid error code means for the connection. */
export function plaidErrorKind(code: string | null | undefined, type?: string | null): BankFeedErrorKind {
  switch (code) {
    case "ITEM_LOGIN_REQUIRED":
    case "INVALID_CREDENTIALS":
    case "INSUFFICIENT_CREDENTIALS":
    case "ACCESS_NOT_GRANTED":
    case "NO_ACCOUNTS":
    case "INVALID_UPDATED_USERNAME":
    case "USER_PERMISSION_REVOKED":
      return "reauth";
    case "ITEM_NOT_FOUND":
    case "INVALID_ACCESS_TOKEN":
      return "gone";
    case "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION":
      return "restart";
    case "PRODUCT_NOT_READY":
    case "INSTITUTION_DOWN":
    case "INSTITUTION_NOT_RESPONDING":
    case "INSTITUTION_NOT_AVAILABLE":
    case "RATE_LIMIT_EXCEEDED":
    case "INTERNAL_SERVER_ERROR":
      return "retry";
  }
  if (type === "RATE_LIMIT_EXCEEDED" || type === "API_ERROR" || type === "INSTITUTION_ERROR") return "retry";
  return "fatal";
}

// --- Client -----------------------------------------------------------------

export class PlaidProvider implements BankFeedProvider {
  readonly id = "plaid" as const;

  constructor(
    private readonly config: PlaidConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${HOSTS[this.config.environment]}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Plaid-Version": PLAID_VERSION },
        body: JSON.stringify({ client_id: this.config.clientId, secret: this.config.secret, ...body }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new BankFeedError(
        `Plaid did not answer ${path}: ${err instanceof Error ? err.message : String(err)}`,
        "retry",
        null,
      );
    }

    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Left as null; handled below.
    }

    if (!res.ok) {
      const e = (json ?? {}) as PlaidErrorBody;
      const kind = res.status >= 500 && !e.error_code ? "retry" : plaidErrorKind(e.error_code, e.error_type);
      throw new BankFeedError(
        `Plaid ${path} failed (${res.status}${e.error_code ? ` ${e.error_code}` : ""})${e.error_message ? `: ${e.error_message}` : ""}`,
        kind,
        e.error_code ?? null,
        e.request_id ?? null,
      );
    }
    if (json === null) {
      throw new BankFeedError(`Plaid ${path} returned an unreadable body`, "retry", null);
    }
    return json as T;
  }

  async startConnection(input: StartConnectionInput): Promise<ConnectStart> {
    const body: Record<string, unknown> = {
      client_name: "Alfa",
      language: "en",
      country_codes: ["GB"],
      user: { client_user_id: input.clientUserId },
      redirect_uri: input.redirectUri,
    };
    if (input.webhookUrl) body.webhook = input.webhookUrl;
    if (input.credentials) {
      // Update mode: reconfirm consent or repair the login on an existing item.
      body.access_token = input.credentials;
    } else {
      body.products = ["transactions"];
      body.transactions = { days_requested: DAYS_REQUESTED };
    }
    const res = await this.call<{ link_token: string; expiration: string }>("/link/token/create", body);
    return { kind: "plaid_link", linkToken: res.link_token, expiresAt: res.expiration };
  }

  async completeConnection(publicToken: string): Promise<CompletedConnection> {
    const res = await this.call<{ access_token: string; item_id: string }>("/item/public_token/exchange", {
      public_token: publicToken,
    });
    return { credentials: res.access_token, externalId: res.item_id };
  }

  async getConnection(accessToken: string): Promise<ConnectionDetails> {
    const res = await this.call<{ accounts: PlaidAccount[]; item: PlaidItem }>("/accounts/get", {
      access_token: accessToken,
    });
    const expires = res.item.consent_expiration_time ? new Date(res.item.consent_expiration_time) : null;
    return {
      externalId: res.item.item_id,
      institutionId: clean(res.item.institution_id),
      institutionName: clean(res.item.institution_name),
      consentExpiresAt: expires && !Number.isNaN(expires.getTime()) ? expires : null,
      accounts: res.accounts.map(mapPlaidAccount),
    };
  }

  async syncTransactions(accessToken: string, cursor: string | null): Promise<FeedSyncPage> {
    const body: Record<string, unknown> = {
      access_token: accessToken,
      count: SYNC_PAGE_SIZE,
      options: { include_original_description: true },
    };
    if (cursor) body.cursor = cursor;
    const res = await this.call<PlaidSyncResponse>("/transactions/sync", body);
    return {
      added: res.added.map(mapPlaidTransaction),
      modified: res.modified.map(mapPlaidTransaction),
      removedIds: res.removed.map((r) => r.transaction_id),
      nextCursor: res.next_cursor,
      hasMore: res.has_more,
    };
  }

  async disconnect(accessToken: string): Promise<void> {
    await this.call("/item/remove", { access_token: accessToken });
  }

  /**
   * Plaid's key for `keyId`, kept for an hour so a rotation (which sets
   * `expired_at`) is seen soon after. Unknown ids aren't kept, and the cache
   * is capped, since whoever sends a webhook chooses the id.
   */
  private async verificationKey(keyId: string, now: Date): Promise<PlaidVerificationKey> {
    const cached = verificationKeys.get(keyId);
    if (cached && now.getTime() - cached.fetchedAt < VERIFICATION_KEY_TTL_MS && !cached.key.expired_at) {
      return cached.key;
    }
    verificationKeys.delete(keyId);
    const res = await this.call<{ key: PlaidVerificationKey }>("/webhook_verification_key/get", { key_id: keyId });
    if (!res.key.expired_at) {
      if (verificationKeys.size >= MAX_VERIFICATION_KEYS) {
        // Maps keep insertion order, so this drops the oldest.
        const oldest = verificationKeys.keys().next().value;
        if (oldest !== undefined) verificationKeys.delete(oldest);
      }
      verificationKeys.set(keyId, { key: res.key, fetchedAt: now.getTime() });
    }
    return res.key;
  }

  /**
   * Plaid signs each webhook with an ES256 JWT in the Plaid-Verification
   * header, carrying a SHA-256 of the body. Check the signature against
   * Plaid's published key, that it's recent, and that the body matches.
   * https://plaid.com/docs/api/webhooks/webhook-verification/
   */
  async parseWebhook(rawBody: string, headers: Headers, now: Date = new Date()): Promise<FeedWebhookEvent> {
    const jwt = headers.get("plaid-verification");
    const reject = (why: string) => new BankFeedError(`Plaid webhook rejected: ${why}`, "fatal", "WEBHOOK_UNVERIFIED");
    if (!jwt) throw reject("no Plaid-Verification header");
    const parts = jwt.split(".");
    if (parts.length !== 3) throw reject("malformed token");
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

    let header: { alg?: string; kid?: string };
    let payload: { iat?: number; request_body_sha256?: string };
    try {
      header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
      payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    } catch {
      throw reject("malformed token");
    }
    if (header.alg !== "ES256" || !header.kid) throw reject("unexpected algorithm");

    const jwk = await this.verificationKey(header.kid, now);
    if (jwk.expired_at) throw reject("key has expired");
    const { expired_at: _expired, ...publicJwk } = jwk;
    const valid = verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key: createPublicKey({ key: publicJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(signaturePart, "base64url"),
    );
    if (!valid) throw reject("bad signature");
    if (typeof payload.iat !== "number" || Math.abs(now.getTime() / 1000 - payload.iat) > WEBHOOK_MAX_AGE_S) {
      throw reject("token too old");
    }
    const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
    const claimed = Buffer.from(payload.request_body_sha256 ?? "", "utf8");
    if (claimed.length !== bodyHash.length || !timingSafeEqual(claimed, Buffer.from(bodyHash, "utf8"))) {
      throw reject("body doesn't match");
    }

    let body: PlaidWebhookBody;
    try {
      body = JSON.parse(rawBody) as PlaidWebhookBody;
    } catch {
      throw reject("body isn't JSON");
    }
    return mapPlaidWebhook(body);
  }
}

type PlaidVerificationKey = JsonWebKey & { expired_at?: number | null };

/** Plaid's current verification keys by id, with when each was fetched. */
const verificationKeys = new Map<string, { key: PlaidVerificationKey; fetchedAt: number }>();
const VERIFICATION_KEY_TTL_MS = 60 * 60 * 1000;
/** Plaid has only a few live keys at once; this is plenty. */
const MAX_VERIFICATION_KEYS = 20;

/** Plaid's guidance: reject webhooks signed more than five minutes ago. */
const WEBHOOK_MAX_AGE_S = 5 * 60;

export interface PlaidWebhookBody {
  webhook_type?: string;
  webhook_code?: string;
  item_id?: string;
  error?: { error_code?: string; error_type?: string } | null;
  consent_expiration_time?: string | null;
}

/** What a verified Plaid webhook means for the connection it names. */
export function mapPlaidWebhook(body: PlaidWebhookBody): FeedWebhookEvent {
  const code = `${body.webhook_type ?? "?"}.${body.webhook_code ?? "?"}`;
  const externalId = body.item_id ?? null;
  const event = (kind: FeedWebhookEvent["kind"], extra: Partial<FeedWebhookEvent> = {}): FeedWebhookEvent => ({
    externalId,
    kind,
    code,
    ...extra,
  });

  if (body.webhook_type === "TRANSACTIONS") {
    return event(body.webhook_code === "SYNC_UPDATES_AVAILABLE" ? "sync_available" : "ignored");
  }
  if (body.webhook_type !== "ITEM") return event("ignored");
  switch (body.webhook_code) {
    case "ERROR":
      return event(plaidErrorKind(body.error?.error_code, body.error?.error_type) === "reauth" ? "reauth" : "ignored");
    case "USER_PERMISSION_REVOKED":
    case "USER_ACCOUNT_REVOKED":
      return event("reauth");
    case "PENDING_EXPIRATION":
    case "PENDING_DISCONNECT": {
      const at = body.consent_expiration_time ? new Date(body.consent_expiration_time) : null;
      return event("consent_expiring", { consentExpiresAt: at && !Number.isNaN(at.getTime()) ? at : null });
    }
    case "LOGIN_REPAIRED":
      return event("repaired");
    default:
      return event("ignored");
  }
}
