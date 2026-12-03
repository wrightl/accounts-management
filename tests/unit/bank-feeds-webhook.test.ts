import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { mapPlaidWebhook, PlaidProvider } from "@/lib/bank/feeds/plaid";
import { BankFeedError } from "@/lib/bank/feeds/types";
import { backoffAfter } from "@/lib/bank/feeds/sync";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-12-03T12:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const { privateKey: otherKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });

let kidCounter = 0;

/** A Plaid-style verification JWT for `body`, signed with `key`. */
function signWebhook(body: string, opts: { key?: typeof privateKey; iat?: number; kid: string; bodyHash?: string }) {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: opts.kid, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iat: opts.iat ?? Math.floor(NOW.getTime() / 1000),
      request_body_sha256: opts.bodyHash ?? createHash("sha256").update(body).digest("hex"),
    }),
  ).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: opts.key ?? privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function setup(expiredAt: number | null = null) {
  const kid = `kid-${++kidCounter}`;
  const jwk = { ...publicKey.export({ format: "jwk" }), alg: "ES256", kid, use: "sig", created_at: 1, expired_at: expiredAt };
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ key: jwk }), { status: 200 }));
  const provider = new PlaidProvider({ environment: "sandbox", clientId: "cid", secret: "sec" }, fetchImpl as unknown as typeof fetch);
  return { kid, provider, fetchImpl };
}

const BODY = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item_1" });

function headers(jwt: string | null) {
  const h = new Headers();
  if (jwt) h.set("Plaid-Verification", jwt);
  return h;
}

describe("Plaid webhook verification", () => {
  it("accepts a correctly signed, recent webhook and fetches the key once", async () => {
    const { kid, provider, fetchImpl } = setup();
    const jwt = signWebhook(BODY, { kid });
    const event = await provider.parseWebhook(BODY, headers(jwt), NOW);
    expect(event).toEqual({ externalId: "item_1", kind: "sync_available", code: "TRANSACTIONS.SYNC_UPDATES_AVAILABLE" });

    await provider.parseWebhook(BODY, headers(jwt), NOW);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sandbox.plaid.com/webhook_verification_key/get");
    expect(JSON.parse(init.body as string).key_id).toBe(kid);
  });

  it("rejects a missing header, a wrong signature, a changed body, an old token and an expired key", async () => {
    const { kid, provider } = setup();
    const rejects = async (body: string, jwt: string | null, now = NOW) => {
      const err = await provider.parseWebhook(body, headers(jwt), now).catch((e) => e);
      expect(err).toBeInstanceOf(BankFeedError);
      expect(err.code).toBe("WEBHOOK_UNVERIFIED");
    };

    await rejects(BODY, null);
    await rejects(BODY, "not.a.jwt.at.all");
    await rejects(BODY, signWebhook(BODY, { kid, key: otherKey }));
    await rejects(BODY.replace("item_1", "item_2"), signWebhook(BODY, { kid }));
    await rejects(BODY, signWebhook(BODY, { kid, iat: Math.floor(NOW.getTime() / 1000) - 10 * 60 }));

    const expired = setup(1_700_000_000);
    const err = await expired.provider.parseWebhook(BODY, headers(signWebhook(BODY, { kid: expired.kid })), NOW).catch((e) => e);
    expect(err).toBeInstanceOf(BankFeedError);
  });
});

describe("mapPlaidWebhook", () => {
  it("fetches a cached key again after an hour and rejects it once Plaid has rotated it", async () => {
    const { kid, provider, fetchImpl } = setup();
    const live = await fetchImpl();
    const liveKey = (await live.json()).key;
    fetchImpl.mockClear();
    fetchImpl
      .mockImplementationOnce(async () => new Response(JSON.stringify({ key: liveKey }), { status: 200 }))
      .mockImplementationOnce(
        async () => new Response(JSON.stringify({ key: { ...liveKey, expired_at: 1_790_000_000 } }), { status: 200 }),
      );

    await provider.parseWebhook(BODY, headers(signWebhook(BODY, { kid })), NOW);
    const later = new Date(NOW.getTime() + 30 * 60 * 1000);
    await provider.parseWebhook(BODY, headers(signWebhook(BODY, { kid, iat: Math.floor(later.getTime() / 1000) })), later);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const afterRotation = new Date(NOW.getTime() + 61 * 60 * 1000);
    const err = await provider
      .parseWebhook(BODY, headers(signWebhook(BODY, { kid, iat: Math.floor(afterRotation.getTime() / 1000) })), afterRotation)
      .catch((e) => e);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(BankFeedError);
    expect(err.message).toContain("expired");
  });

  it("doesn't keep keys Plaid doesn't know", async () => {
    const { kid, provider, fetchImpl } = setup();
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ error_code: "INVALID_FIELD" }), { status: 400 }));
    const jwt = signWebhook(BODY, { kid });
    for (let i = 0; i < 2; i++) {
      const err = await provider.parseWebhook(BODY, headers(jwt), NOW).catch((e) => e);
      expect(err).toBeInstanceOf(BankFeedError);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("turns Plaid's webhooks into what Alfa does next", () => {
    expect(mapPlaidWebhook({ webhook_type: "ITEM", webhook_code: "ERROR", item_id: "i", error: { error_code: "ITEM_LOGIN_REQUIRED" } }).kind).toBe("reauth");
    expect(mapPlaidWebhook({ webhook_type: "ITEM", webhook_code: "ERROR", item_id: "i", error: { error_code: "INSTITUTION_DOWN" } }).kind).toBe("ignored");
    expect(mapPlaidWebhook({ webhook_type: "ITEM", webhook_code: "USER_PERMISSION_REVOKED", item_id: "i" }).kind).toBe("reauth");
    expect(mapPlaidWebhook({ webhook_type: "ITEM", webhook_code: "LOGIN_REPAIRED", item_id: "i" }).kind).toBe("repaired");
    expect(mapPlaidWebhook({ webhook_type: "TRANSACTIONS", webhook_code: "INITIAL_UPDATE", item_id: "i" }).kind).toBe("ignored");

    const expiring = mapPlaidWebhook({
      webhook_type: "ITEM",
      webhook_code: "PENDING_EXPIRATION",
      item_id: "i",
      consent_expiration_time: "2027-01-01T00:00:00Z",
    });
    expect(expiring).toMatchObject({ kind: "consent_expiring", externalId: "i" });
    expect(expiring.consentExpiresAt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("backoffAfter", () => {
  it("doubles from an hour and caps at a day", () => {
    const hours = (n: number) => (backoffAfter(n, NOW).getTime() - NOW.getTime()) / 3_600_000;
    expect([1, 2, 3, 4, 5, 6, 10].map(hours)).toEqual([1, 2, 4, 8, 16, 24, 24]);
  });
});
