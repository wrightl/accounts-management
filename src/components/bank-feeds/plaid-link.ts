"use client";

/**
 * Opens Plaid Link, Plaid's consent journey, in the browser. Plaid loads it
 * from its own CDN in an iframe, so Alfa never sees the person's bank
 * sign-in. Allowed by the CSP in next.config.ts.
 *
 * UK banks sign people in on the bank's own site or app (OAuth), which
 * leaves Alfa mid-journey. The token is kept in localStorage, not
 * sessionStorage, because on a phone the bank's app sends people back in a
 * new browser tab. It's only kept for a short while and is removed once used.
 */

const SCRIPT_SRC = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
const STORAGE_KEY = "alfa.bankFeeds.link";
/** Long enough to sign in at the bank; Plaid's own token lasts longer. */
const PENDING_LINK_MAX_AGE_MS = 30 * 60 * 1000;

interface PlaidHandler {
  open(): void;
  destroy(): void;
}

interface PlaidExitError {
  error_code?: string;
  display_message?: string | null;
}

interface PlaidGlobal {
  create(config: {
    token: string;
    receivedRedirectUri?: string;
    onSuccess(publicToken: string): void;
    onExit(error: PlaidExitError | null): void;
  }): PlaidHandler;
}

declare global {
  interface Window {
    Plaid?: PlaidGlobal;
  }
}

let loading: Promise<PlaidGlobal> | null = null;

function loadPlaid(): Promise<PlaidGlobal> {
  if (window.Plaid) return Promise.resolve(window.Plaid);
  loading ??= new Promise<PlaidGlobal>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => (window.Plaid ? resolve(window.Plaid) : reject(new Error("Plaid Link didn't load")));
    script.onerror = () => {
      loading = null;
      reject(new Error("Plaid Link couldn't be loaded. Check your connection and try again."));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** A Link session in progress: new connection, or an existing one being reconfirmed. */
export interface PendingLink {
  linkToken: string;
  connectionId: string | null;
}

export function rememberPendingLink(pending: PendingLink, now = Date.now()): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...pending, savedAt: now }));
  } catch {
    // Private mode: the OAuth return page will ask the person to start again.
  }
}

export function takePendingLink(now = Date.now()): PendingLink | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingLink> & { savedAt?: unknown };
    const fresh = typeof parsed.savedAt === "number" && now - parsed.savedAt <= PENDING_LINK_MAX_AGE_MS;
    if (!fresh) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return typeof parsed.linkToken === "string"
      ? { linkToken: parsed.linkToken, connectionId: typeof parsed.connectionId === "string" ? parsed.connectionId : null }
      : null;
  } catch {
    return null;
  }
}

export function forgetPendingLink(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

export type LinkOutcome =
  | { kind: "success"; publicToken: string }
  | { kind: "exit"; message: string | null };

/** Open Link and wait for the person to finish or close it. */
export async function runPlaidLink(linkToken: string, receivedRedirectUri?: string): Promise<LinkOutcome> {
  const Plaid = await loadPlaid();
  return new Promise<LinkOutcome>((resolve) => {
    const handler = Plaid.create({
      token: linkToken,
      receivedRedirectUri,
      onSuccess(publicToken) {
        handler.destroy();
        resolve({ kind: "success", publicToken });
      },
      onExit(error) {
        handler.destroy();
        resolve({ kind: "exit", message: error?.display_message ?? (error ? "The bank connection didn't finish." : null) });
      },
    });
    handler.open();
  });
}
