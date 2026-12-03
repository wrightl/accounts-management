import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  mapPlaidAccount,
  mapPlaidTransaction,
  PlaidProvider,
  plaidErrorKind,
  type PlaidTransaction,
} from "@/lib/bank/feeds/plaid";
import { BankFeedError } from "@/lib/bank/feeds/types";

// Shaped from Plaid's API reference for /transactions/sync and /accounts/get.
// Swap for payloads recorded from the Plaid sandbox once credentials exist.
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, "../fixtures/bank/plaid", name), "utf8"));

const page1 = fixture("transactions-sync-page-1.json");
const page2 = fixture("transactions-sync-page-2.json");
const accountsGet = fixture("accounts-get.json");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function provider(fetchImpl: typeof fetch) {
  return new PlaidProvider({ environment: "sandbox", clientId: "cid", secret: "sec" }, fetchImpl);
}

describe("mapPlaidTransaction", () => {
  const [tesco, acme, adobe] = page1.added as PlaidTransaction[];

  it("flips Plaid's sign so money out is negative pence", () => {
    const mapped = mapPlaidTransaction(tesco!);
    expect(mapped.row.amountPence).toBe(-1840);
    expect(mapped.row.externalId).toBe("tx_tesco");
    expect(mapped.row.bookedAt).toBe("2026-11-03");
    expect(mapped.externalAccountId).toBe("acc_current");
    expect(mapped.pending).toBe(false);
    expect(mapped.row.skipReason).toBeUndefined();
  });

  it("prefers the merchant name and keeps the bank's own description", () => {
    const mapped = mapPlaidTransaction(tesco!);
    expect(mapped.row.counterparty).toBe("Tesco");
    expect(mapped.row.description).toBe("TESCO STORES 2041 LONDON");
  });

  it("uses the payer and reference for money in", () => {
    const mapped = mapPlaidTransaction(acme!);
    expect(mapped.row.amountPence).toBe(120000);
    expect(mapped.row.counterparty).toBe("Acme Ltd");
    expect(mapped.row.reference).toBe("INV-0042");
    expect(mapped.row.description).toBe("ACME LTD INV-0042");
  });

  it("keeps Plaid's categories in raw rather than as Alfa categories", () => {
    const mapped = mapPlaidTransaction(tesco!);
    expect(mapped.row.spendingCategory).toBeNull();
    expect(mapped.row.raw).toMatchObject({
      plaid_transaction_id: "tx_tesco",
      category: "FOOD_AND_DRINK",
      category_detailed: "FOOD_AND_DRINK_GROCERIES",
      currency: "GBP",
    });
  });

  it("marks pending transactions and copes with missing optional fields", () => {
    const mapped = mapPlaidTransaction(adobe!);
    expect(mapped.pending).toBe(true);
    expect(mapped.row.reference).toBeNull();
  });

  it("marks non-GBP rows to be skipped", () => {
    const mapped = mapPlaidTransaction(page2.added[0]);
    expect(mapped.row.skipReason).toBe("non_gbp");
  });

  it("rounds floating point amounts to whole pence without a negative zero", () => {
    const base = tesco!;
    expect(mapPlaidTransaction({ ...base, amount: 0.1 + 0.2 }).row.amountPence).toBe(-30);
    expect(Object.is(mapPlaidTransaction({ ...base, amount: 0 }).row.amountPence, 0)).toBe(true);
    expect(mapPlaidTransaction({ ...base, amount: -0.005 }).row.amountPence).toBe(0);
  });

  it("falls back to the official name for unnamed accounts", () => {
    expect(mapPlaidAccount(accountsGet.accounts[1]).name).toBe("Business Saver");
    expect(mapPlaidAccount(accountsGet.accounts[0])).toMatchObject({ mask: "4821", currency: "GBP" });
  });
});

describe("plaidErrorKind", () => {
  it("sorts Plaid errors into what the connection should do next", () => {
    expect(plaidErrorKind("ITEM_LOGIN_REQUIRED")).toBe("reauth");
    expect(plaidErrorKind("ITEM_NOT_FOUND")).toBe("gone");
    expect(plaidErrorKind("TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION")).toBe("restart");
    expect(plaidErrorKind("INSTITUTION_DOWN")).toBe("retry");
    expect(plaidErrorKind("SOMETHING_NEW", "API_ERROR")).toBe("retry");
    expect(plaidErrorKind("INVALID_FIELD", "INVALID_REQUEST")).toBe("fatal");
  });
});

describe("PlaidProvider", () => {
  it("sends credentials in the body with a pinned API version and omits a null cursor", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(page1));
    const page = await provider(fetchImpl as unknown as typeof fetch).syncTransactions("access-sandbox-1", null);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sandbox.plaid.com/transactions/sync");
    expect((init.headers as Record<string, string>)["Plaid-Version"]).toBe("2020-09-14");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ client_id: "cid", secret: "sec", access_token: "access-sandbox-1", count: 500 });
    expect(body).not.toHaveProperty("cursor");

    expect(page.added).toHaveLength(3);
    expect(page.nextCursor).toBe("cursor-page-1");
    expect(page.hasMore).toBe(true);
  });

  it("passes the cursor and reports removed ids", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(page2));
    const page = await provider(fetchImpl as unknown as typeof fetch).syncTransactions("tok", "cursor-page-1");
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.cursor).toBe("cursor-page-1");
    expect(page.removedIds).toEqual(["tx_old_pending"]);
  });

  it("asks for transactions and 24 months for a new connection, and uses update mode to reconfirm", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ link_token: "link-sandbox-1", expiration: "2026-12-02T12:00:00Z" }));
    const p = provider(fetchImpl as unknown as typeof fetch);

    const started = await p.startConnection({ clientUserId: "user-uuid", redirectUri: "https://alfa.example/cb" });
    expect(started).toEqual({ kind: "plaid_link", linkToken: "link-sandbox-1", expiresAt: "2026-12-02T12:00:00Z" });
    const first = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(first).toMatchObject({
      country_codes: ["GB"],
      products: ["transactions"],
      transactions: { days_requested: 730 },
      user: { client_user_id: "user-uuid" },
    });
    expect(first).not.toHaveProperty("access_token");

    await p.startConnection({ clientUserId: "user-uuid", redirectUri: "https://alfa.example/cb", credentials: "tok" });
    const update = JSON.parse((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as string);
    expect(update.access_token).toBe("tok");
    expect(update).not.toHaveProperty("products");
  });

  it("reads the institution and consent expiry from /accounts/get", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(accountsGet));
    const details = await provider(fetchImpl as unknown as typeof fetch).getConnection("tok");
    expect(details).toMatchObject({ externalId: "item_123", institutionId: "ins_117181", institutionName: "Starling Bank" });
    expect(details.consentExpiresAt?.toISOString()).toBe("2027-03-02T09:00:00.000Z");
    expect(details.accounts.map((a) => a.externalAccountId)).toEqual(["acc_current", "acc_savings"]);
  });

  it("turns Plaid error bodies into BankFeedErrors", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { error_type: "ITEM_ERROR", error_code: "ITEM_LOGIN_REQUIRED", error_message: "the login details have changed", request_id: "req_9" },
        400,
      ),
    );
    const err = await provider(fetchImpl as unknown as typeof fetch).syncTransactions("tok", null).catch((e) => e);
    expect(err).toBeInstanceOf(BankFeedError);
    expect(err).toMatchObject({ kind: "reauth", code: "ITEM_LOGIN_REQUIRED", requestId: "req_9" });
    expect(err.message).not.toContain("tok");
  });

  it("treats a network failure or an unexplained 5xx as temporary", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(provider(down as unknown as typeof fetch).syncTransactions("tok", null)).rejects.toMatchObject({ kind: "retry" });

    const bad = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(provider(bad as unknown as typeof fetch).syncTransactions("tok", null)).rejects.toMatchObject({ kind: "retry" });
  });
});
