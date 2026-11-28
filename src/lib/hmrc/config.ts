import "server-only";
import { serverEnv } from "@/env";
import { appBaseUrl } from "@/lib/billing/stripe";
import { secretBoxConfigured } from "@/lib/crypto/secret-box";

export type HmrcEnvironment = "sandbox" | "production";

/** HMRC's API hosts. OAuth authorise and token endpoints live on the same host. */
const API_BASE: Record<HmrcEnvironment, string> = {
  sandbox: "https://test-api.service.hmrc.gov.uk",
  production: "https://api.service.hmrc.gov.uk",
};

/** Scopes for VAT, which every company asks for when it connects. */
export const HMRC_VAT_SCOPES = ["read:vat", "write:vat"] as const;

/** Scopes for Income Tax (roadmap item 19), which sole traders ask for as well. */
export const HMRC_ITSA_SCOPES = ["read:self-assessment", "write:self-assessment"] as const;

/**
 * The scopes a company asks for when it connects. Sole traders ask for Income
 * Tax too once it is switched on here; a company connected before then has to
 * connect again (see {@link missingHmrcScopes}).
 */
export function hmrcScopesFor(entityType: string | null | undefined): string[] {
  return entityType === "sole_trader" && hmrcItsaEnabled()
    ? [...HMRC_VAT_SCOPES, ...HMRC_ITSA_SCOPES]
    : [...HMRC_VAT_SCOPES];
}

/** The scopes a company should have that its connection wasn't granted. */
export function missingHmrcScopes(entityType: string | null | undefined, granted: readonly string[]): string[] {
  return hmrcScopesFor(entityType).filter((s) => !granted.includes(s));
}

/** HMRC refresh tokens last 18 months from when the company granted access. */
export const HMRC_GRANT_MONTHS = 18;

export interface HmrcConfig {
  environment: HmrcEnvironment;
  apiBase: string;
  clientId: string;
  clientSecret: string;
  /** Must match a redirect URI registered on the HMRC Developer Hub application. */
  redirectUri: string;
}

export function hmrcEnvironment(): HmrcEnvironment {
  return serverEnv().HMRC_ENV;
}

export function hmrcApiBase(environment: HmrcEnvironment = hmrcEnvironment()): string {
  return API_BASE[environment];
}

export function hmrcRedirectUri(): string {
  return `${appBaseUrl()}/api/hmrc/callback`;
}

/**
 * Whether companies can connect to HMRC: switched on, with client credentials
 * and an encryption key for the tokens. Until then the HMRC card stays hidden.
 */
export function hmrcConnectEnabled(): boolean {
  const env = serverEnv();
  return (
    env.HMRC_CONNECT_ENABLED === "true" &&
    Boolean(env.HMRC_CLIENT_ID) &&
    Boolean(env.HMRC_CLIENT_SECRET) &&
    secretBoxConfigured()
  );
}

/**
 * Whether Making Tax Digital for Income Tax is switched on here. It has its
 * own switch because HMRC approves software for VAT and Income Tax separately:
 * asking for scopes the HMRC application isn't subscribed to would stop every
 * company connecting, VAT included.
 */
export function hmrcItsaEnabled(): boolean {
  return hmrcConnectEnabled() && serverEnv().HMRC_ITSA_ENABLED === "true";
}

export class HmrcNotConfiguredError extends Error {
  constructor() {
    super("The HMRC connection isn't set up on this server yet.");
    this.name = "HmrcNotConfiguredError";
  }
}

export function hmrcConfig(): HmrcConfig {
  if (!hmrcConnectEnabled()) throw new HmrcNotConfiguredError();
  const env = serverEnv();
  const environment = env.HMRC_ENV;
  return {
    environment,
    apiBase: API_BASE[environment],
    clientId: env.HMRC_CLIENT_ID!,
    clientSecret: env.HMRC_CLIENT_SECRET!,
    redirectUri: hmrcRedirectUri(),
  };
}
