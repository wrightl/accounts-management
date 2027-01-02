# Correcting past claims and director's loans in the app

Planned 31st December 2026, and brought up to date the same day with the shared categories, refunds, mileage and use of home changes on main (up to PR #183). For limited companies. Sole traders are out of scope.

## Why

A company reimbursed directors for costs its accountant later said weren't allowable. The money really left the bank, so the directors owe it back. Today Alfa can't record this:

1. A reimbursed expense can't be changed or deleted, and a paid reimbursement can't be reopened.
2. Money between a director and the company needs two unconnected records, in or out: a loan entry, and a "Tax or loan" explanation on the bank payment.
3. Claims from before the opening balances still show as owed, although the opening loan balances already include them. They also lower "safe to pay". The only way to close them is a pretend reimbursement.
4. A corporation tax payment can now be explained as "Tax or loan" (PR #180), so it no longer stays unreconciled. But Alfa doesn't know which tax or which year it paid, so it can't stop setting that tax aside. Setting opening balances also stops Alfa setting aside the tax still owed for that year.

## Decisions

- **Disallow the claim, not undo the reimbursement.** The reimbursement and its bank payment stay as they happened. A mixed run keeps its valid expenses, and nothing has to be split or paid again.
- **Keep it first, delete it later.** A disallowed claim stays visible with its receipt and a reason. It can then be restored, or deleted for good.
- **Admins only** can disallow, restore and delete these claims. Locked periods stay protected for everyone, admins included.
- **Three related gaps are in scope:** linking bank payments to a director's loan, settling claims from before the opening balances, and recording corporation tax payments.

## 1. Disallow a claim: built

The rules are in `src/lib/expenses/disallow.ts` and the screens in `src/components/expenses/disallow.tsx`. **Delete permanently** below is part 2 and isn't built.

### What the person sees

- On an expense that is Reimbursable or Reimbursed, admins get **Not an allowable claim**. It asks for a reason and shows the effect before saving:
  - Reimbursed: "[Director] was paid back £X, and will now owe it to the company."
  - Reimbursable: "The company will no longer owe [director] £X."
  - Dated on or before the opening balances: "Your opening balances already cover £X of this, so it won't change today's director's loan balances."
- Several expenses can be selected on the Expenses list and disallowed together with one reason.
- The expense then shows **Not allowed**, with the reason, who did it and when. It is read-only. Admins get **Restore claim** and **Delete permanently**.
- The Expenses list has a "Not allowed" filter. These rows are shown but left out of the totals.
- A paid reimbursement shows how much was allowed and how much wasn't, adding up to the amount paid.

### Data

- New `expense_status` value `disallowed`, labelled "Not allowed".
- New columns on `expenses`: `disallowed_at`, `disallowed_by_user_id`, `disallowed_reason` and `disallowed_from_status` (used by Restore).
- New permission `claims:correct`, held by admins only.

A status is safer than a flag beside the old status. Loan balances, amounts owed and bank matching already list the statuses they include, so they leave the new one out without being changed.

### Figures

Loan balances need no new calculation. The balance is expenses paid personally less reimbursements, so when the expense drops out and the reimbursement stays, the director owes the difference.

Costs are different. Fourteen queries include everything that isn't `pending`, so each would still count a disallowed claim:

| Area | File |
|---|---|
| Profit and loss, category reports | `src/lib/reports/queries.ts` (4) |
| Client and order profitability, rebilling | `src/lib/profitability/queries.ts` (4) |
| Average spend in safe to pay | `src/lib/safe-to-pay/queries.ts` |
| Forecast | `src/lib/forecast/queries.ts` |
| VAT return | `src/lib/vat-return/queries.ts` |
| Earliest record date | `src/lib/ledger/queries.ts` |
| Miles already claimed at the full rate | `src/lib/expenses/mileage-claimed.ts` |
| Accountant pack scope | `src/lib/accountant/record-scope.ts` |

All but the last use one shared condition, `expenseCountsAsCost` (not pending, not disallowed). A test fails if a query compares the status with `pending` directly again.

The accountant pack is the exception. It must still load disallowed claims, for two reasons: `src/lib/year-end/checks.ts` looks up every expense on a run and would fail on a missing one, and the accountant should see what was removed. They go in their own "Claims not allowed" section and are left out of every total and every year-end check on expenses, such as missing receipts.

The assistant's tools (`src/lib/assistant/tools/records.ts`) share the pack scope:

- `search_expenses` leaves disallowed claims out unless asked for by status, as it does pending ones, so its total stays a total of real costs.
- `get_expense` gives the reason, the date and who marked it.
- `get_reimbursement` says how much of the run wasn't allowed.
- No tool can disallow, restore or delete a claim.

### Mileage and use of home

These are new on main, and both limit what can be claimed later:

- **Mileage.** A disallowed claim no longer uses up the 10,000 miles at the full rate. Disallow and restore take the same lock as saving a claim (`lockMileageClaims`). Other claims keep the amounts they were given. Restoring is refused if the full rate miles have since been used by another claim, because the amount already paid can't be priced again.
- **Use of home.** One flat rate claim is allowed per person per month, enforced by `uniq_expenses_home_claim`. A disallowed claim would block the correct one for that month, so the index gains `and disallowed_at is null`. Restoring is refused with the existing "already been claimed for this month" message if another claim has taken the month.

### Rules

- Refused if the expense is recharged on an invoice, linked directly to a bank payment, or if its date or the reimbursement's paid date is in a locked period.
- Only for costs a person paid. A cost the company paid directly is handled by its category, so the action isn't offered.
- On a reimbursement that hasn't been paid, the claim is taken off and the total recalculated. If nothing is left, that reimbursement is removed.
- The status change is one `UPDATE` with the old status in its `WHERE`, in the same transaction as the reimbursement change, with the reimbursement row locked. A reimbursement paid at the same moment can't leave the two disagreeing.
- Disallow and restore both write to the audit log.

## 2. Delete a disallowed claim

- **Delete permanently** appears only on a disallowed claim. The confirmation offers the receipt as a download and says this can't be undone.
- It deletes the expense, its place on the reimbursement and its receipt files. Files go after the database change commits, so a failed delete never loses a receipt.
- The audit entry keeps the reference, date, description, amount and reason.
- New column `reimbursements.removed_claims_pence` adds up what was deleted from a run. The run can still say "£X in claims since removed", and the year-end check doesn't report a mismatch.
- The locked period rules above still apply.

## 3. Settle claims from before the opening balances: built

The rules are in `src/lib/expenses/settle.ts` and the screens in `src/components/ledger/old-claims.tsx`.

- Once opening balances are saved, Tax & reserves lists unpaid claims dated on or before that date, below the opening balances: "Are these claims already in your opening balances?" The list stays until each is dealt with, so nothing is lost by leaving it.
- Claims are grouped by person. They are ticked to start with for anyone whose opening loan balance was entered. Anyone else's are listed with a note but not ticked, because a balance of nil and no balance look the same. Settling them is still allowed, and deliberately not refused by the server: a director whose balance came to nil can have claims already counted in it.
- Settled claims get the status `in_opening_balance`, labelled "Included in opening balances". They stay as valid costs in their own year. They are no longer owed, can't go on a reimbursement, and no longer lower safe to pay. They can't be edited, deleted or marked as not allowed until put back.
- A claim on an unpaid reimbursement is listed, but has to be taken off that first.
- A claim's own page has **Put back to reimbursable**. Clearing the opening balances, or moving them to an earlier date, puts back the claims they no longer cover in the same transaction. That includes a trial balance import, which sets the same balances.
- Allowed in a locked period, because no year's profit, tax or loan balance changes.
- Permission: `books:lock`, the same as setting opening balances, so an accountant can do it too.
- The accountant pack still shows a settled claim as owed for periods up to the opening balances date, and not for later ones.

## 4. Link bank payments to a director's loan

- On Transactions, the Explain dialog for money in gets **Director paid money in**, and the "Not an expense" dialog for money out (`money-out-dialog.tsx`) gets **Paid to a director**. Both are for one payment at a time and limited companies only. Pick the director and add an optional note.
- This makes the loan entry and reconciles the bank payment together, using the bank's date and amount.
- If an unlinked entry already exists for the same amount and direction, Alfa offers to link that instead, so nobody adds it twice.
- A payment already explained as "Tax or loan" can be changed to this in one step.
- Unlinking removes an entry that the link created, and keeps one a person typed. Deleting a linked entry unlinks the bank payment. Both respect the period lock.
- The Director's loans page shows which entries are linked to the bank.
- Payments dated on or before the opening balances are refused with an explanation, as the loan form does today.
- Data: new match type `director_loan`, and `reconciliation_matches.director_loan_entry_id`. A new column on `director_loan_entries` records whether the link created the entry.
- Permission: `accounts:write`, the same as adding a loan entry today.

## 5. Record corporation tax payments

- The "Not an expense" dialog gets **Corporation tax payment**, with a choice of year end. It suggests the year whose payment is due nearest. It is chosen first for payments in the shared "Tax payments" category.
- "Tax or loan" stays for VAT, PAYE and company loans. A corporation tax payment already explained that way can be changed in one step, and Alfa lists any it finds in "Tax payments" so past payments aren't missed.
- It is never a cost, so profit and retained earnings don't change.
- Opening balances get a new optional field, **Corporation tax still owed**. Safe to pay and the forecast set that amount aside until payments cover it.
- For a year with a recorded payment or an opening amount, Alfa sets aside what is left to pay. Other years work as they do now: the estimate is set aside until the due date. This avoids holding tax back forever for companies that paid it before this feature existed.
- The "where does this come from" explanations for safe to pay and the forecast (`src/lib/explain/figures.ts`) show the tax owed and what has been paid.
- Data: new match type `corporation_tax`, `reconciliation_matches.tax_year_end` and `companies.opening_corporation_tax_pence`.
- VAT and PAYE payments keep the "Tax or loan" explanation.

## Migrations

Drizzle runs all pending migrations in one transaction, and Postgres can't use a new enum value in the transaction that adds it. So each migration only adds its enum values and columns, with no check, index or data change using a new value. The use of home index tests the `disallowed_at` column, not the new status, so it can change in the same migration. No existing data is changed. The next migration number is 0144.

## Assistant tools: done first

Built ahead of the pull requests below, because they only read what Alfa already holds and let the correction be checked before and after:

- **Reimbursements:** `search_reimbursements` and `get_reimbursement`, with the expenses on each run and its bank payment.
- **Expenses:** `search_expenses` now filters by status and payer, needs no search text, and pages. `get_expense` opens one.
- **Director's loans:** `directors_loans` shows what makes up each balance, `directors_loan_entries` lists the entries, and `reserves_and_corporation_tax` gives the opening balances.
- **Bank:** `search_bank_payments` lists each payment and what it's matched to, and can show only unmatched ones.
- **Sales:** quotes, orders, credit notes and recurring invoices.

Each uses the permission of the page showing the same records, and an accountant sees only what the accountant pack contains.

## Pull requests

Each leaves the app working.

1. **Disallow and restore a claim (built).** Status, permission, shared cost condition, expense and reimbursement screens, bulk action, mileage and use of home rules, accountant pack section, assistant tools, and the status label on web and mobile.
2. **Settle claims from before the opening balances (built).**
3. **Link bank payments to a director's loan.**
4. **Corporation tax payments** and the opening tax field.
5. **Delete a disallowed claim permanently.**

PRs 1 and 2 are enough to correct a company's books without workarounds. PRs 3 and 4 replace steps that have a workaround today. Deleting comes last because it can't be undone, and is best added once disallowing has been used for real.

## Tests

- **Figures:** one company with a mixed paid reimbursement. Disallow part of it, then check profit and loss, tax, loan balances, safe to pay, forecast, VAT, profitability and the accountant pack. Restore it and check every figure returns to where it started.
- **Opening balances:** disallowing a claim from before them leaves today's loan balance unchanged.
- **Timing:** disallow while the reimbursement is being paid, edited or bank-linked, and while the books are being locked. Settle a claim while it is being added to a reimbursement. Link one bank payment twice at once.
- **Limits on claims:** disallowing a mileage claim frees its full rate miles, and a use of home claim frees its month. Restoring either is refused once another claim has used them, including when both arrive together.
- **Access:** co-founders, accountants and people from another company are refused each action.
- **Pack:** builds with disallowed claims on a run, and with deleted ones, without a false mismatch.
- **Mobile:** an installed app that doesn't know the new statuses still shows the expense list.

Each PR runs `verify-change`.

## Out of scope

- Reopening a paid reimbursement.
- Splitting one bank payment across several records.
- Costs the company paid directly.
- Year-end adjustments such as depreciation. The accountant's figures still come in through the opening balances.
