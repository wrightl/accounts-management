# Provisioning & deployment setup

Steps to take the platform live on Vercel with Neon, Clerk, Blob, Resend, Google
SSO and the custom subdomain. Items marked **(you)** are dashboard/DNS actions
outside the repo; once done, add the listed secrets to the Cursor agent
**Secrets** panel so the environment can run everything end-to-end here too.

## 1. Vercel project **(you)**

1. Import `github.com/wrightl/accounts-management` into the Vercel team.
2. Framework preset: **Next.js** (auto-detected).
3. Production branch: `main` → deploys on every merge to `main` (default).
4. Preview deployments for pull requests: leave enabled (default).

## 2. Neon Postgres (Vercel integration) **(you)**

1. Vercel → Storage / Integrations → **Neon** → connect to the project.
2. This injects `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct).
3. Enable **"create a database branch per preview"** so PR previews get
   isolated databases. **Verify this is on** — if Preview shares Production's
   `DATABASE_URL`, every PR build will migrate production. Confirm in Neon
   dashboard (branch per preview) and that Preview env vars are branch-scoped.
4. Schema migrations run automatically on every Vercel **build** (`npm run build`
   → `scripts/migrate-on-build.mjs` → Drizzle migrator over a direct `pg`
   connection when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is set). Prefer
   `DATABASE_URL_UNPOOLED` for migrations. CI builds without a database skip
   migrate. Do **not** use `npm run db:push` against Neon. Make schema changes
   with `npm run db:generate`, which writes a folder
   `drizzle/<UTC timestamp>_<name>/` holding `migration.sql` and
   `snapshot.json`; edit the generated SQL if you need to, but keep its
   snapshot. `npm run db:check` (a required CI step) fails when `schema.ts` has
   changes with no migration, or when a branch's migration clashes with one
   merged to main since. To fix a clash, merge main, delete your branch's own
   unmerged migration folder and run `npm run db:generate` again. Never use
   `drizzle-kit generate --fix-conflicts`: it can delete migrations that
   databases have already run.
5. After schema migrate, the same install step runs **data migrations**
   (`src/db/data-migrations/`). The first one bootstraps the platform operator
   (`lee+admin@dotanddashconsulting.com` as `platform_admin`, no company) and
   sends a Clerk invitation when `CLERK_SECRET_KEY` is set. Platform operators
   use `/platform` **only** — they never join a tenant or complete company
   onboarding. Later operators are invited from **Platform → Users**. Do not
   run ad-hoc SQL or CLI seeds against production; add a new data migration
   (or use the app) instead.

## 3. Clerk (Vercel integration + Clerk dashboard) **(you)**

1. Vercel → Integrations → **Clerk** → connect. Injects
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
2. In the Clerk dashboard:

- **Google SSO**: enable Google as a social connection, linked to the
  `dotanddashconsulting.com` Google Workspace. **Do not** restrict the
  allowed domain (the accountant signs in with a non-Workspace Google
  account).
- **Invite-only accountant**: disable open sign-up (or restrict), and invite
  the accountant explicitly. Admins can also invite from **Dashboard → Users**.
  The same accountant Google account can be invited to **multiple companies**
  (read-only + export); founders remain one company per login.
- **Roles**: do **not** put roles in Clerk metadata. First sign-in creates a
  `users` row as **pending**. Self-serve onboarding makes the founder
  **admin** of their new company. Platform operators come from install-time
  data migrations / the portal Users page and go to `/platform` — they never
  join a company. Assign company roles from **Dashboard → Users**. Keep
  sign-up invite-only so random Google accounts cannot wander in.
- **Paths**: sign-in `/sign-in`, sign-up `/sign-up`, after sign-in
  `/dashboard` (platform operators are redirected to `/platform`; tenants
  without a company go to `/onboarding`), after sign-up `/onboarding` (set
  `NEXT_PUBLIC_CLERK_SIGN_IN_FORCE_REDIRECT_URL` and
  `NEXT_PUBLIC_CLERK_SIGN_UP_FORCE_REDIRECT_URL`).

## 4. Vercel Blob **(you)**

1. Vercel → Storage → **Blob** → create a store.
2. Injects `BLOB_READ_WRITE_TOKEN` (required in production — the app will not
   fall back to in-memory storage).
3. Receipts and invoice PDFs are stored with `access: "private"` and streamed
   through authorised routes.

## 4b. Cron secret **(you)**

1. Generate a long random string and set `CRON_SECRET` on the Vercel project
   (Production + Preview).
2. Vercel Cron calls `/api/cron/daily` once per day (Hobby limit) with
   `Authorization: Bearer $CRON_SECRET`. If the variable is missing,
   `/api/cron/*` returns 503 — it does **not** run open.
3. For inbound-email retries every 15 minutes (blocked on Hobby Vercel Cron),
   add GitHub Actions secrets on the repo:

- `CRON_SECRET` — same value as Vercel Production
- `APP_URL` — `https://alfa.dotanddashconsulting.com` (no trailing slash) Workflow: `.github/workflows/cron-inbound-email.yml`.

## 4c. Client IP header (assistant rate limits)

The AI assistant endpoint `/api/mcp` limits failed tokens per IP (see
`src/lib/rate-limit.ts`). It takes the caller's IP from the first entry in
`X-Forwarded-For`, then `X-Real-IP`. That's only safe when the host's proxy
**overwrites** the header. If it adds to the end of what the client sent, a
client can pick its own IP and get around the limit.

- **Vercel:** overwrites `X-Forwarded-For`, so there's nothing to set.
- **Any other host:** before going live, check what its proxy does.
  - If it puts the client's IP in a header of its own, set `CLIENT_IP_HEADER`
    to that header's name, for example `CF-Connecting-IP` on Cloudflare.
  - If it only adds to `X-Forwarded-For`, make the outermost proxy overwrite
    the header, or set `CLIENT_IP_HEADER` to a header the proxy sets itself.

## 5. Email — Resend **(you)**

1. Create a Resend account/API key → set `RESEND_API_KEY` and `EMAIL_PROVIDER=resend`.
   In production, `EMAIL_PROVIDER=console` is **rejected** (sends throw) — do not
   leave the default console transport on the live project.
2. Verify the sending domain (add the DNS records Resend provides for **outbound**).
3. Enable **Receiving** on `inbound.dotanddashconsulting.com` (MX on the `inbound` host — separate from the `alfa` website CNAME and from apex mail). This domain is shared with other apps; each app uses its own local-part prefix.
4. Create a webhook → `https://alfa.dotanddashconsulting.com/api/webhooks/resend` with event `email.received`. Copy the signing secret → `RESEND_WEBHOOK_SECRET`. Other apps on this domain get their own webhook for the same event and ignore addresses that are not theirs.
5. Set inbound routing env:

- `EXPENSE_INBOUND_DOMAIN=inbound.dotanddashconsulting.com` (the receiving domain)
- `EXPENSE_INBOUND_PREFIX=alfa.expenses` (local-part prefix)
  Each founder gets a personal address shown on **Expenses**:
  `alfa.expenses+{companySlug}.{userSlug}@inbound.dotanddashconsulting.com`
  (e.g. `alfa.expenses+dot-dash-consulting.lee@inbound.dotanddashconsulting.com`).
  Forward or send receipt emails to that address; the app creates **pending**
  expenses for that user and company. Unrelated aliases (`info@`, `hello@`, …)
  are ignored.

6. The provider is abstracted in `src/lib/email` — swap it later without touching call sites.

## 5b. Stripe Billing **(you)** — manual account (not Vercel Marketplace)

1. Create a **UK** Stripe account at stripe.com (GBP settlement).
2. Create four Products/Prices in `gbp` (amounts are whatever you set in Stripe):
    - Essentials monthly
    - Essentials yearly
    - Premium monthly
    - Premium yearly
3. Create a restricted API key (Checkout, Billing, Customers, Webhooks) → `STRIPE_SECRET_KEY`.
4. Publishable key → `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`.
5. Webhook endpoint → `https://alfa.dotanddashconsulting.com/api/webhooks/stripe`  
   Events: `checkout.session.completed`, `customer.subscription.created|updated|deleted`,
   `invoice.paid`, `invoice.payment_failed`, `invoice.upcoming`.  
   Signing secret → `STRIPE_WEBHOOK_SECRET`.
6. In-app billing on **Settings → Billing**: plan changes (Subscriptions API with
   proration), invoice history, and cancel / resume at period end. **Update card**
   opens Stripe Customer Portal (`payment_method_update` flow) — enable payment
   method updates in Stripe → Settings → Billing → Customer portal.
7. Paste the four `price_…` IDs into **Platform → Settings → Stripe plans** (not Vercel env).
   Name, description, and amounts are loaded from Stripe and cached.
8. Optional: enable Stripe Tax + UK VAT registration, then set `STRIPE_TAX_ENABLED=true`.
9. Confirm `/platform/health` shows Stripe keys and price IDs as configured.

### Client invoice payments (Stripe Connect)

Tenants can let clients pay invoices by card from the invoice link (`/i/{token}`).
Each tenant connects **their own** Stripe account (Standard-style: full Stripe
dashboard, they pay Stripe's fees, Stripe handles disputes). Alfa takes no fee.

1. Stripe → **Connect** → get started as a platform (UK). Complete the platform
   profile so Stripe will create connected accounts.
2. Add these permissions to the restricted key: **Connect** (Accounts, Account
   links) write, and **Checkout Sessions** write (used on connected accounts).
3. Add a second webhook endpoint, set to **Listen to events on Connected accounts**:
   `https://alfa.dotanddashconsulting.com/api/webhooks/stripe-connect`  
   Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `account.updated`.  
   Signing secret → `STRIPE_CONNECT_WEBHOOK_SECRET` (separate from `STRIPE_WEBHOOK_SECRET`).
4. Tenants connect from **Settings → Online payments**. Pay buttons appear only once
   Stripe reports `charges_enabled` for their account.

Card payments are recorded on the invoice (method `card`). Stripe pays out to the
tenant's bank in batches net of fees, so payout bank rows won't match individual
invoices one-to-one.

Legacy: `STRIPE_PRICE_ESSENTIALS_MONTHLY` / `_YEARLY` / `STRIPE_PRICE_PREMIUM_*` env vars only
seed empty DB columns on first read after migration `0041_stripe_price_ids`. Prefer
Platform Settings going forward; you can remove the env vars once the DB is seeded.

## 5c. HMRC (Making Tax Digital) **(you)**

Lets a company's admin connect Alfa to HMRC (Settings → HMRC). Hidden until every
variable below is set.

1. On the [HMRC Developer Hub](https://developer.service.hmrc.gov.uk), create an
   application in the sandbox and subscribe it to the VAT (MTD) API.
2. Add redirect URIs: `https://<your domain>/api/hmrc/callback` for each
   environment that connects, e.g. the preview and production domains, and
   `http://localhost:3001/api/hmrc/callback` for local development. They must
   match `NEXT_PUBLIC_APP_URL` exactly.
3. Set the variables:

| Variable | Value |
| --- | --- |
| `HMRC_CLIENT_ID`, `HMRC_CLIENT_SECRET` | from the Developer Hub application |
| `HMRC_ENV` | `sandbox` until HMRC approves production access, then `production` |
| `SECRET_BOX_KEY` | `openssl rand -base64 32`; encrypts HMRC tokens in the database. Keep it safe: tokens sealed with a lost key can't be read, and companies must connect again |
| `HMRC_CONNECT_ENABLED` | `true` to show Settings → HMRC |
| `HMRC_ITSA_ENABLED` | `true` once the Developer Hub application is subscribed to the Business Details (MTD) 2.0 and Obligations (MTD) 3.0 APIs, so sole traders also ask for Income Tax access. Leave it unset in production until HMRC approves Alfa for Income Tax: asking for scopes the application isn't subscribed to stops every company connecting |

To rotate `SECRET_BOX_KEY`, move the current value to `SECRET_BOX_KEY_PREVIOUS`
and set a new `SECRET_BOX_KEY`. Tokens are re-sealed with the new key as they
are next used, and sole traders' National Insurance numbers at their next
Income Tax sync; remove the previous key once every connection has been used or
reconnected. A number sealed with a key that is gone reads as not added, and
the owner enters it again.

In the sandbox, sign in on HMRC's site with a test user made with HMRC's Create
Test User API, not a real Government Gateway account.

For Income Tax (roadmap item 19), make an individual test user with
`mtd-it` among its services, and enter its National Insurance number on the
Income Tax page. In the sandbox the Business Details and Obligations APIs
answer with HMRC's test data for any valid number; the `Gov-Test-Scenario`
values they document (such as `OPEN` or `CUMULATIVE`) can be passed in tests.
Companies that connected before `HMRC_ITSA_ENABLED` was set see a prompt to
connect again, as their grant covers VAT only.

**Fraud prevention headers.** Every call to HMRC carries the device and network
details HMRC requires (`src/lib/hmrc/fraud-headers.ts`). The web app keeps them
in two cookies set by a small script; the mobile app sends them in an
`X-Alfa-Device` header. Optionally set `HMRC_VENDOR_PUBLIC_IP` to Alfa's public
IP address for the `Gov-Vendor-Public-IP` and `Gov-Vendor-Forwarded` headers;
they're left out without it.

To check the headers with HMRC's Test Fraud Prevention Headers API in CI,
subscribe the sandbox application to that API too and add its credentials as
the GitHub Actions secrets `HMRC_SANDBOX_CLIENT_ID` and
`HMRC_SANDBOX_CLIENT_SECRET`. The check is skipped when they're missing.

**VAT periods.** Once a VAT registered company connects, Alfa fetches its VAT
obligations from HMRC straight away, again every day in the daily cron, and
when an admin clicks "Check with HMRC now" in Settings → HMRC. Deadlines then
shows HMRC's periods and due dates in place of the calculated quarters, and a
return HMRC has received shows as done. The company's VAT number in Settings
must be set, as HMRC's API is keyed on it.

**VAT returns.** The VAT returns page (Reporting) works out each period's nine
boxes. Admins, co-founders and the accountant can mark a return as prepared,
and only admins can submit it, after confirming HMRC's declaration. An accepted
return stores HMRC's receipt, locks the books to the period end and emails the
person who submitted it. In the sandbox, submit for the test organisation's
open periods; HMRC's sandbox accepts any figures.

**What's owed and paid.** Each check with HMRC also fetches the company's VAT
liabilities and payments for the last year. The VAT returns page shows what is
still to pay and each payment beside the bank row that paid it, and Safe to pay
and the forecast use HMRC's amounts for any quarter HMRC has charged.

**Filed returns and corrections.** Each check also reads back HMRC's copy of
up to four filed returns Alfa hasn't read yet, once each. A filed period's page
shows HMRC's figures beside what Alfa sent and what the books say now. When the
books now give different VAT for a filed return, the next return to file shows
the difference. If its net value is within HMRC's limit (£10,000, or 1% of that
return's Box 6 up to £50,000), anyone who can prepare returns can carry it into
that return, in Box 1 or Box 4; over the limit, Alfa points to form VAT652.
HMRC has no copy of returns filed before Making Tax Digital, so those can't be
checked.

Alfa can't send `Gov-Client-Public-Port`, because Vercel doesn't pass on the
port the client connected from. HMRC's validator reports it as missing, and the
CI check allows that one error. Before going live, tell HMRC why it can't be
sent, as their validator asks (a draft is in `docs/hmrc-public-port-email.md`).

### Moving to HMRC production

HMRC grants production credentials only after checking the software. In order:

1. **Sandbox testing.** With the final code, in the sandbox: connect, check the
   VAT periods, submit a return for an open period, see the receipt, and check
   with HMRC again so the period shows as filed, its return is read back and
   the liabilities and payments load. HMRC looks for these calls in the
   sandbox logs of the application.
2. **Fraud prevention headers.** The CI check against HMRC's Test Fraud
   Prevention Headers API passes with only the `Gov-Client-Public-Port` error,
   and HMRC has the explanation for it.
3. **Application details on the Developer Hub.** Add the production redirect
   URI, the privacy policy and terms of use URLs (`/privacy` and `/terms`), and
   complete HMRC's checklist for the application, including how Alfa stores
   tokens (sealed with `SECRET_BOX_KEY`) and who can submit (admins only, after
   the declaration).
4. **Ask for production credentials.** HMRC reviews the application and may
   ask for a demonstration. Once approved, it issues production credentials,
   which are separate from the sandbox ones.
5. **Switch over.** On Vercel Production only, set `HMRC_CLIENT_ID` and
   `HMRC_CLIENT_SECRET` to the production values and `HMRC_ENV=production`.
   Keep Preview on the sandbox. Connections are per environment, so each
   company connects again in production; sandbox connections, periods and
   submissions stay in the database marked `sandbox` and aren't shown.
6. **First live return.** Have a pilot company file one quarter, check the
   receipt and that the next check with HMRC shows it filed with matching
   figures, before inviting others.

## 6. Custom subdomain **(you)**

1. Vercel → Project → **Domains** → add `accounts.dotanddashconsulting.com`.
2. In **Squarespace DNS**, add the record Vercel shows — typically a `CNAME`
   for `accounts` → `cname.vercel-dns.com`.
3. Set `NEXT_PUBLIC_APP_URL=https://alfa.dotanddashconsulting.com`.

## 7. Secrets to add to the Cursor agent **(you)**

So the Cloud Agent environment can build/run/test with real services, add these
in the Secrets panel:

- `DATABASE_URL`, `DATABASE_URL_UNPOOLED`
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`
- `BLOB_READ_WRITE_TOKEN`
- `CRON_SECRET` (required — cron routes return 503 until this is set)
- `RESEND_API_KEY` (+ set `EMAIL_PROVIDER=resend`)
- `RESEND_WEBHOOK_SECRET`, `EXPENSE_INBOUND_DOMAIN`, `EXPENSE_INBOUND_PREFIX` (inbound expense emails)
- `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`
- (Optional legacy seed) `STRIPE_PRICE_ESSENTIALS_MONTHLY`, `STRIPE_PRICE_ESSENTIALS_YEARLY`, `STRIPE_PRICE_PREMIUM_MONTHLY`, `STRIPE_PRICE_PREMIUM_YEARLY` — prefer Platform → Settings

Use **test/development** credentials here where possible; production values live
in Vercel.

## 8. Preview environment (`preview` branch) **(you)**

A long-lived staging copy at `https://alfa.preview.dotanddashconsulting.com`,
deployed from the `preview` branch. It is Vercel's built-in **Preview**
environment with **branch-scoped** env vars (Git branch = `preview`), which
override the general Preview values for that branch only. PR previews keep the
general Preview values. It never shares users, data, email or payments with
production.

### 8.1 Branch and domain

1. Create the branch: `git switch -c preview origin/main && git push -u origin preview`.
2. Vercel → Project → **Settings → Domains** → add
   `alfa.preview.dotanddashconsulting.com` → connect to **Preview**, Git branch
   `preview`.
3. Squarespace DNS: `CNAME` host `alfa.preview` → the target Vercel shows
   (usually `cname.vercel-dns.com`).

### 8.2 Deployment protection

Standard Protection puts Vercel login in front of every domain except
production's. That blocks Resend and Stripe webhooks and the cron call.

1. Settings → **Deployment Protection** → **Protection Bypass for
   Automation** → create a secret.
2. Append `?x-vercel-protection-bypass=<secret>` to every webhook URL below.
   The cron call sends it as the `x-vercel-protection-bypass` header.
3. Testers need a Vercel account on the team. If they don't have one, turn
   protection off instead (on Hobby that unprotects all PR previews too).

### 8.3 Neon database

1. With branch-per-preview on, the `preview` git branch gets its own Neon
   branch, which is reused on every deploy. Migrations and data migrations run on
   build, and `0001_platform_admin` invites the operator through the **dev**
   Clerk instance.
2. **A Neon branch is a copy of its parent's data.** Created from production,
   it holds real customer data. Before the first deploy, create the
   `preview` Neon branch **schema-only**, or from an empty parent. Then point the
   branch-scoped `DATABASE_URL` / `DATABASE_URL_UNPOOLED` at it.

### 8.4 Clerk: Development instance

1. Clerk dashboard → this app → **Development** instance → API keys.
2. Configure it like production (§3): Google social connection (dev instance
   uses Clerk's shared OAuth credentials), sign-up restricted, same paths.
   `*.clerk.accounts.dev` is already allowed in the CSP (`next.config.ts`).

### 8.5 Resend

1. **Outbound**: reuse the verified sending domain. You can use a separate
   API key so it can be revoked on its own.
2. **Inbound**: add `inbound-preview.dotanddashconsulting.com` as a receiving
   domain and add its `MX` record (host `inbound-preview`) in Squarespace.
   Preview must **not** share `inbound.…`: short aliases (`lee@…`) exist in
   both databases, so both environments would claim the same email. Each
   environment ignores mail for the other's domain.
3. Webhook → `https://alfa.preview.dotanddashconsulting.com/api/webhooks/resend?x-vercel-protection-bypass=<secret>`,
   event `email.received` → signing secret → `RESEND_WEBHOOK_SECRET`.

### 8.6 Stripe: test mode

1. In **test mode**, create the four Products/Prices (§5b), the restricted key
   and Connect.
2. Two test-mode webhooks with the same events as production:
   `…/api/webhooks/stripe?x-vercel-protection-bypass=<secret>` and
   `…/api/webhooks/stripe-connect?x-vercel-protection-bypass=<secret>`
   (connected accounts).
3. After the first deploy, paste the test `price_…` IDs into the preview app's
   **Platform → Settings → Stripe plans**.

### 8.7 Env vars: Preview, Git branch `preview`

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://alfa.preview.dotanddashconsulting.com` |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | the schema-only `preview` Neon branch (§8.3) |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | dev instance `pk_test_…` / `sk_test_…` |
| `NEXT_PUBLIC_CLERK_SIGN_IN_FORCE_REDIRECT_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_FORCE_REDIRECT_URL` | same paths as production |
| `EMAIL_PROVIDER` | `resend` |
| `RESEND_API_KEY` | preview key (or production's) |
| `RESEND_WEBHOOK_SECRET` | from the preview webhook (§8.5) |
| `EMAIL_FROM` | e.g. `Alfa (Preview) <accounts@dotanddashconsulting.com>` |
| `EXPENSE_INBOUND_DOMAIN` | `inbound-preview.dotanddashconsulting.com` |
| `EXPENSE_INBOUND_PREFIX` | `alfa.expenses` |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | test mode `sk_test_…` / `pk_test_…` |
| `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET` | from the test webhooks (§8.6) |
| `CRON_SECRET` | new random value, not production's |
| `BLOB_READ_WRITE_TOKEN` | token for a separate preview Blob store |
| `PLATFORM_ADMIN_EMAILS` | optional break-glass list |
| `HMRC_CLIENT_ID`, `HMRC_CLIENT_SECRET`, `HMRC_ENV=sandbox` | the sandbox Developer Hub application (§5c) |
| `SECRET_BOX_KEY` | its own random value, not production's (§5c) |
| `HMRC_CONNECT_ENABLED` | `true` to try connecting on preview |
| `HMRC_ITSA_ENABLED` | `true` to try Income Tax on preview, once the sandbox application is subscribed to the Income Tax APIs |

`AI_GATEWAY_API_KEY`, `COMPANIES_HOUSE_API_KEY` and the VAPID keys can be shared
with production. Leave `FCM_*` unset unless you test mobile push.

### 8.8 Cron

Vercel Cron only fires on production. To drain inbound email on preview, call
`https://alfa.preview.dotanddashconsulting.com/api/cron/inbound-email` with
`Authorization: Bearer <preview CRON_SECRET>` and the bypass header, either by
hand or from a GitHub Actions `preview` environment.

### 8.9 Verify

- [ ] Push to `preview` → deployment is assigned `alfa.preview.dotanddashconsulting.com`
- [ ] `/robots.txt` disallows everything (non-production `VERCEL_ENV`)
- [ ] Sign in works via the Clerk dev instance (dev-mode badge visible)
- [ ] `/platform/health` all green
- [ ] Email to an alias `@inbound-preview…` shows up as a pending expense on preview only
- [ ] Stripe test checkout updates the subscription (webhook delivered, 2xx)

## Go-live checklist

- [ ] Neon **"branch per preview"** enabled (Preview must not share Production `DATABASE_URL`)
- [ ] `DATABASE_URL_UNPOOLED` on Production (and Preview branches)
- [ ] `EMAIL_PROVIDER=resend` + verified domain + `RESEND_*` (`console` is rejected in production)
- [ ] `CRON_SECRET` set; Vercel cron firing; GH secrets `CRON_SECRET` + `APP_URL`
- [ ] Resend webhook → production `/api/webhooks/resend`
- [ ] Off Vercel only: the proxy overwrites `X-Forwarded-For`, or `CLIENT_IP_HEADER` is set (section 4c)
- [ ] First Production deploy applied data migration `0001_platform_admin` (Clerk invite received)
- [ ] Remove unused `ALLOW_PROD_SEED` from Vercel if it was set for the old CLI seed
- [ ] HMRC: production credentials issued and `HMRC_ENV=production` on Production only (section 5c, "Moving to HMRC production")
- [ ] `/platform` health all green
- [ ] Errors appear in `/platform` logs (`reportError` / `onRequestError`); add Sentry when you outgrow `platform_logs`
