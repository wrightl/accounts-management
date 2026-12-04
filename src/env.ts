import { z } from 'zod';
import { PRODUCT_LOCKUP } from '@/lib/product';

/**
 * Centralised, typed access to environment variables.
 *
 * Validation is intentionally *lazy*: importing this module never throws, so
 * the app can build and run public pages / tests before every secret is set.
 * Call {@link serverEnv} where a value is actually required at request time,
 * and it will throw a clear error if the variable is missing.
 */
const serverSchema = z.object({
    // Database (Neon). DATABASE_URL and DATABASE_URL_UNPOOLED are managed by
    // the Neon integration and use the owner role. In production the app
    // connects with DATABASE_URL_APP instead: the pooled URL for the alfa_app
    // role, which can only read and write rows (src/db/connection-string.ts,
    // docs/SECURITY.md). Migrations use DATABASE_URL_MIGRATE if set, else
    // DATABASE_URL_UNPOOLED, and never DATABASE_URL_APP.
    DATABASE_URL: z.string().url().optional(),
    DATABASE_URL_UNPOOLED: z.string().url().optional(),
    DATABASE_URL_APP: z.string().url().optional(),
    DATABASE_URL_MIGRATE: z.string().url().optional(),

    // Clerk authentication.
    CLERK_SECRET_KEY: z.string().optional(),

    // File storage (Vercel Blob).
    BLOB_READ_WRITE_TOKEN: z.string().optional(),

    // AI Gateway (optional — required when receipt OCR provider is ai_gateway).
    AI_GATEWAY_API_KEY: z.string().optional(),

    // Companies House public data API (optional — lookups are hidden when unset).
    COMPANIES_HOUSE_API_KEY: z.string().optional(),

    // Email (Resend). Provider is pluggable — see src/lib/email.
    EMAIL_PROVIDER: z.enum(['resend', 'console']).default('console'),
    RESEND_API_KEY: z.string().optional(),
    RESEND_WEBHOOK_SECRET: z.string().optional(),
    EMAIL_FROM: z
        .string()
        .default(`${PRODUCT_LOCKUP} <accounts@dotanddashconsulting.com>`),
    /** Domain that receives inbound expense emails (Resend Receiving). */
    EXPENSE_INBOUND_DOMAIN: z.string().default('inbound.dotanddashconsulting.com'),
    /** Local-part prefix for per-user plus-addresses, e.g. alfa.expenses+company.user@inbound.dotanddashconsulting.com. */
    EXPENSE_INBOUND_PREFIX: z.string().default('alfa.expenses'),

    // Stripe Billing (manual keys — not Vercel Marketplace).
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    /** Signing secret for the Connect webhook endpoint (invoice payments on connected accounts). */
    STRIPE_CONNECT_WEBHOOK_SECRET: z.string().optional(),
    STRIPE_TAX_ENABLED: z.enum(['true', 'false']).optional(),

    // Cron / automation. Routes refuse to run until CRON_SECRET is set.
    CRON_SECRET: z.string().optional(),

    // Optional break-glass /platform emails (comma-separated). Unset = none.
    PLATFORM_ADMIN_EMAILS: z.string().optional(),

    // Web Push (VAPID). Optional — push is no-op when unset.
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().default('mailto:support@dotanddashconsulting.com'),

    // Firebase Cloud Messaging (optional — mobile push no-op when unset).
    FCM_PROJECT_ID: z.string().optional(),
    FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),

    // HMRC (Making Tax Digital). The connection is hidden until the client
    // credentials and SECRET_BOX_KEY are set and HMRC_CONNECT_ENABLED is "true".
    HMRC_CLIENT_ID: z.string().optional(),
    HMRC_CLIENT_SECRET: z.string().optional(),
    /** Which HMRC environment to talk to. Sandbox until production approval. */
    HMRC_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
    HMRC_CONNECT_ENABLED: z.enum(['true', 'false']).optional(),
    /**
     * "true" to ask sole traders for Income Tax access as well, once Alfa's
     * HMRC application is subscribed to the Income Tax APIs (roadmap item 19).
     */
    HMRC_ITSA_ENABLED: z.enum(['true', 'false']).optional(),
    /**
     * Alfa's public IP address as HMRC sees it, for the Gov-Vendor-Public-IP
     * and Gov-Vendor-Forwarded fraud prevention headers. Left out when unset.
     */
    HMRC_VENDOR_PUBLIC_IP: z.union([z.ipv4(), z.ipv6()]).optional(),

    // Live bank feeds through Plaid (Open Banking). Hidden until the
    // credentials and SECRET_BOX_KEY are set and BANK_FEEDS_ENABLED is "true".
    PLAID_CLIENT_ID: z.string().optional(),
    PLAID_SECRET: z.string().optional(),
    /** Which Plaid environment to talk to. Sandbox until production access is granted. */
    PLAID_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
    BANK_FEEDS_ENABLED: z.enum(['true', 'false']).optional(),

    // Encryption for secrets kept in the database (see src/lib/crypto/secret-box.ts).
    // base64 of 32 random bytes: openssl rand -base64 32
    SECRET_BOX_KEY: z.string().optional(),
    /** The key before the current one, kept only to decrypt during a rotation. */
    SECRET_BOX_KEY_PREVIOUS: z.string().optional(),

    NODE_ENV: z
        .enum(['development', 'test', 'production'])
        .default('development'),
});

const clientSchema = z.object({
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().optional(),
    NEXT_PUBLIC_APP_URL: z.string().url().optional(),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().optional(),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
});

type ServerEnv = z.infer<typeof serverSchema>;
type ClientEnv = z.infer<typeof clientSchema>;

let cachedServer: ServerEnv | null = null;

/** Test helper — clear the lazy env cache after mutating process.env. */
export function resetServerEnvCache() {
    cachedServer = null;
}

export function serverEnv(): ServerEnv {
    if (cachedServer) return cachedServer;
    const parsed = serverSchema.safeParse(process.env);
    if (!parsed.success) {
        throw new Error(
            `Invalid server environment: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`,
        );
    }
    cachedServer = parsed.data;
    return cachedServer;
}

export const clientEnv: ClientEnv = clientSchema.parse({
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:
        process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:
        process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
});

/** A required server value, throwing a clear error when absent. */
export function requireEnv(key: keyof ServerEnv): string {
    const value = serverEnv()[key];
    if (value === undefined || value === null || value === '') {
        throw new Error(
            `Missing required environment variable: ${String(key)}`,
        );
    }
    return String(value);
}
