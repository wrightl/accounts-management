# Security: who can reach customer data

Alfa holds UK companies' books. This page says who can reach that data, with
which credential, and what to do in an emergency. Keep it up to date when any
of it changes.

## Database roles

Production runs on Neon. It has three login roles:

| Role | Can do | Used by | Who holds the password |
| --- | --- | --- | --- |
| `alfa_app` | Read and write rows (`SELECT`, `INSERT`, `UPDATE`, `DELETE`). No schema changes. | The running app: `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in Vercel Production. | Vercel only |
| `neondb_owner` (owner) | Everything, including schema changes. | Migrations only: `DATABASE_URL_MIGRATE` in Vercel Production. | Vercel and the Neon console |
| `alfa_readonly` | `SELECT` only. | Emergencies only (see below). | Lee's password manager. Never in any `.env` file. |

Grants for `alfa_app` and `alfa_readonly` are in `drizzle/0124_app_roles.sql`.
It also sets default privileges, so tables added by later migrations are
covered without another grant. The migration skips a role that doesn't exist,
so local, PGlite and CI databases migrate without these roles.

`scripts/migrate-on-build.mjs`, `scripts/data-migrate.ts` and
`drizzle.config.ts` use `DATABASE_URL_MIGRATE` first, then
`DATABASE_URL_UNPOOLED`, then `DATABASE_URL`. Local dev with one owner URL keeps
working.

The app's runtime SQL is plain row reads and writes, `select ... for update`
row locks and `pg_advisory_xact_lock`. None of these needs more than
`alfa_app`'s grants. `src/db/pglite.ts` creates and resets tables, but only in
tests and local dev with no `DATABASE_URL`.

### Creating the roles

Create the roles with SQL, connected as the owner, not in the Neon console. A
role made in the console, CLI or API is added to `neon_superuser`, which can
create databases and roles and would undo the point of a least-privilege role.
(Check this against Neon's "Manage roles" page when you set it up.)

```sql
CREATE ROLE alfa_app WITH LOGIN PASSWORD '<generated>';
CREATE ROLE alfa_readonly WITH LOGIN PASSWORD '<generated>';
```

Generate each password with `openssl rand -hex 32`. Hex is safe in a connection
URL; base64 can contain `+`, `/` and `=`, which break it unless percent-encoded.
Then run the migrations (or rerun `drizzle/0124_app_roles.sql` by hand) so the
grants apply.

To check a role exists on the branch you're connected to and can log in:

```sql
SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname IN ('alfa_app', 'alfa_readonly');
```

Neon answers "password authentication failed" both for a wrong password and for
a role that isn't on that branch, so check this first.

Roles live on a branch. A branch created from production after this has the
roles too; an older branch doesn't.

### Rotating `alfa_app`'s password

1. Connected as the owner, on the branch the app uses:
   `ALTER ROLE alfa_app WITH LOGIN PASSWORD '<new>';` (`LOGIN` is kept by a
   plain `WITH PASSWORD`, but stating it also fixes a role created without it.)
2. Straight away, update `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in Vercel
   Production and redeploy. Requests fail between the two steps, so do them
   together at a quiet time.
3. Rotate after anyone who might have seen it leaves, or if it may have leaked.

## Connection strings

- Production connection strings never go in `.env.local` or any other file on a
  laptop.
- Local dev and Vercel Preview and Development point at a Neon branch, never at
  production.
- In Vercel, `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DATABASE_URL_MIGRATE`,
  `SECRET_BOX_KEY` and `SECRET_BOX_KEY_PREVIOUS` are Sensitive environment
  variables, so they can't be read back from the dashboard.

Known gap: Vercel gives every environment variable to the running app as well
as the build, so `DATABASE_URL_MIGRATE` is in the app's environment even though
no app code reads it. Running migrations from CI instead of the Vercel build
would close this.

## Encryption at rest

`src/lib/crypto/secret-box.ts` encrypts HMRC OAuth tokens and National
Insurance numbers with `SECRET_BOX_KEY`, which lives only in Vercel. Someone
with database access but not that key can't read them. Rotation steps are in
that file.

## Two-factor sign-in

Two-factor sign-in must be on for every account that can reach production on:

- Neon
- Vercel
- Clerk
- Stripe
- GitHub

## Emergency access to production data

Use this only to investigate a security incident or a fault that can't be
looked into any other way.

1. Write a support note first: the date, the reason, and the companies you
   expect to look at.
2. Connect as `alfa_readonly`, with the password from the password manager.
   Don't save it in a file or shell history.
3. Read only what the reason needs. Don't copy data out of the database.
4. When you're done, add to the note what you looked at and what you found.
