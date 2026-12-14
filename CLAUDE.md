@AGENTS.md

## Rules learned from review

When the same review comment shows up on two PRs, add it here as a rule (or as a lint rule or skill if it can be checked mechanically). The reviewer agent flags candidates with `RULE CANDIDATE:` in its review. Keep each rule to one line with the PR that prompted it.

<!-- - Example: every Drizzle query in src/lib must filter by accountId (#NN) -->

- Every query on a tenant-owned table filters on `companyId` in the same statement, even when an earlier read already checked the parent row (#46, #48). A table with no `company_id` column, such as `reconciliation_matches`, is scoped by a join or subquery to its company-owned parent in that statement (#78). The `tenant-scope/require-company-scope` lint rule checks this; use `rowOfCompany` or `bankTransactionOfCompany` from `src/lib/tenant-scope.ts`.
- A join to a table with a `company_id` column limits the joined table to the company too, in its join condition, for example `and(eq(invoices.clientId, clients.id), eq(clients.companyId, invoices.companyId))` (#116). The lint rule checks this. The exception is `users`: `users.companyId` is only the company the person has open now, so don't filter joins to `users` on it, or an accountant who switched company disappears from what they did.
- Anything sent to HMRC that can't safely be sent twice claims its row before the call (`beginTaxSubmission`), and after an attempt that got no answer asks HMRC whether it arrived before sending again (#121, #123).
- A check that decides whether to write (still uncategorised, no reminder sent today, no similar client yet, period still open) is made in the same statement as the write, or under a row lock in the same transaction, never in an earlier read. Test it by changing the row between the check and the write, or with calls that arrive together (#156, #157).
- A write meant to change only rows in a given state (reopen a dismissed checklist, resume a paused import) is an `UPDATE` with that state in its `WHERE`, never an upsert: when the row is missing it must not create one (#169).
- `unstable_cache` over company data keys and tags by company (`thing:${companyId}`), and every action that changes the answer expires that tag with `updateTag`, so one company's change never waits out the cache or clears another's (#169).
- When a prompt, card or feature moves to another page, check that everyone who saw it before can still reach it, including people without the new page's permission and people for whom the new page is hidden, and that the old and new pages agree on who sees it (#169).
