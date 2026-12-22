# Trial balance and balance sheet

Planned 22nd December 2026. Limited companies only in the first release. Not started.

## Decisions

| Question | Decision |
|---|---|
| Where debits and credits come from | A **stored double-entry ledger**. Entries are written and kept, not worked out each time |
| Who gets it | **Limited companies**. Sole traders on accruals can follow later |
| Year-end adjustments | Journals, suggested journals and a **full fixed asset register** |
| Starting position for our own company | The accountant is still working on the last year, so start **provisionally** and adjust to their trial balance when it arrives |

Out of scope: filing accounts with Companies House or HMRC, payroll calculations, stock, deferred tax calculations, consolidated accounts, foreign-currency bank accounts.

## What accountants use these for

### Trial balance

A list of every account in the books with its balance on one date, in a debit or a credit column. Both columns must add up to the same total.

Accountants use it to:

- check the books before preparing accounts, because every later report is built from it
- spot wrong balances, such as a suspense account that isn't nil or a tax balance that doesn't match HMRC
- post year-end adjustments, then compare the balances before and after
- move a business between accounting systems

A trial balance that balances is not proof that the books are right. A missing expense, or a cost in the wrong account, still balances.

### Balance sheet

What the company owns, what it owes, and what is left for shareholders, on one date.

Accountants use it because:

- it is required. A company's annual accounts [must include one, signed by a director](https://www.gov.uk/annual-accounts), and a [micro-entity](https://www.gov.uk/annual-accounts/microentities-small-and-dormant-companies) can file only that with Companies House
- it shows whether the company can pay its bills
- it shows the retained profit that limits [dividends](https://www.gov.uk/running-a-limited-company/taking-money-out-of-a-limited-company)
- it shows whether directors owe the company money, which can create a [tax charge](https://www.gov.uk/directors-loans/you-owe-your-company-money)
- it catches errors the profit and loss hides, because each balance can be checked against something outside the books: a bank statement, HMRC's figure, or a list of unpaid invoices

## How the values are calculated

Every event is recorded twice, once as a debit and once as a credit of the same amount.

| Type of account | Normal side | Example | In the reports |
|---|---|---|---|
| Asset | Debit | Bank, money owed by clients, equipment | Balance sheet |
| Liability | Credit | VAT, corporation tax, director's loan | Balance sheet |
| Equity | Credit | Share capital, retained earnings | Balance sheet |
| Income | Credit | Sales | Profit and loss |
| Expense | Debit | Travel, depreciation | Profit and loss |

**Trial balance at a date**

- Asset, liability and equity accounts: everything posted up to and including the date.
- Income and expense accounts: only what was posted from the start of that financial year.
- Earlier years' income less expenses is shown as retained earnings brought forward.

**Balance sheet at a date**

```
Fixed assets          = cost - depreciation to date
Current assets        = bank + money owed by clients + prepayments + other debtors
Due within one year   = suppliers + VAT + PAYE + corporation tax + director's loan + accruals
Net current assets    = current assets - due within one year
Net assets            = fixed assets + net current assets - due after one year
Capital and reserves  = share capital + retained earnings brought forward
                        + profit after tax this year - dividends this year
Net assets must equal capital and reserves
```

Some balances move section by their sign. An overdrawn director's loan is money owed **to** the company, so it is an asset. An overdrawn bank account is a liability.

**Example** (invented figures, no VAT)

| Event | Debit | Credit |
|---|---|---|
| Issue 100 shares at £1 | Bank £100 | Share capital £100 |
| Invoice a client £5,000 | Debtors £5,000 | Sales £5,000 |
| Client pays £3,000 | Bank £3,000 | Debtors £3,000 |
| Buy a £1,200 laptop | Equipment £1,200 | Bank £1,200 |
| Director pays £300 of travel personally | Travel £300 | Director's loan £300 |
| Depreciate the laptop for a year over 3 years | Depreciation £400 | Accumulated depreciation £400 |
| Corporation tax at 19% (see note) | Tax charge £817 | Corporation tax owed £817 |

| Trial balance | Debit | Credit |
|---|---:|---:|
| Bank | £1,900 | |
| Debtors | £2,000 | |
| Equipment, cost | £1,200 | |
| Accumulated depreciation | | £400 |
| Director's loan | | £300 |
| Corporation tax owed | | £817 |
| Share capital | | £100 |
| Sales | | £5,000 |
| Travel | £300 | |
| Depreciation | £400 | |
| Tax charge | £817 | |
| **Total** | **£6,617** | **£6,617** |

| Balance sheet | |
|---|---:|
| Fixed assets (£1,200 - £400) | £800 |
| Current assets (£1,900 + £2,000) | £3,900 |
| Due within one year (£300 + £817) | (£1,117) |
| **Net assets** | **£3,583** |
| Share capital | £100 |
| Retained profit (£5,000 - £300 - £400 - £817) | £3,483 |
| **Capital and reserves** | **£3,583** |

Note: tax here is 19% of the £4,300 accounting profit. The real calculation swaps depreciation for capital allowances, so the accountant's figure will differ.

## What Alfa has now

There is no ledger. Reports add up invoices, expenses and bank rows each time. `src/lib/ledger/` holds reserves and director's loans, not double entry.

Already there and reusable:

- Trial balance **import** (`/reserves/trial-balance`), which keeps every line in `opening_balance_lines`
- Profit and loss, corporation tax estimate, director's loans, dividends, write-offs and exchange differences
- Bank opening balances, and running balances in the year-end pack
- `covers_from` and `covers_to` on expenses, and the equipment threshold, which can suggest prepayments and assets
- Books lock, audit log and the accountant role

## Missing functionality

### Needed before the figures can be right

1. **Chart of accounts, journal entries and posting rules.** None exist.
2. **Explaining money out of the bank.** Only money in can be explained as a transfer, tax or loan (`explainBankCredits`). A limited company's payment out can only be an expense, a reimbursement or salary. So a corporation tax payment, dividend, director's drawing or transfer to savings can't be explained. Recording one as an expense would wrongly reduce profit.
3. **"Tax or loan" is one bucket.** VAT, corporation tax, PAYE and loans are different balances.
4. **Director's loan entries aren't linked to the bank.** The same money can sit on the bank as unexplained and on the loan page as an entry.
5. **Transfers aren't paired.** Nothing checks that money leaving one account arrived in another.
6. **Dividends have no paid state.** A declared dividend is owed until it is paid.
7. **Share capital.** Alfa holds the number of shares, not their value or whether they were paid for.
8. **Two rules for early records.** Reserves leave out records before the accounts start date. Director's loans count them. A balance sheet built from both can't balance.
9. **A profit and loss by account.** The trial balance and profit and loss must come from the same place.

### Needed for proper year-end figures

10. Journals, with drafts and automatic reversal
11. Fixed asset register, depreciation and disposals
12. Prepayments and accruals (today they are only listed in the pack)
13. A corporation tax entry that can be changed from estimate to agreed figure
14. Payroll journal: gross pay, employer National Insurance, pension and PAYE owed. Only net pay from the bank is held
15. Card processing fees. Online payments are recorded gross, but the bank receives the amount after fees

### Limits to state on the reports

- VAT cash accounting and the Flat Rate Scheme aren't supported by Alfa's VAT return, so the VAT balance would be wrong for them. Show a warning until they are.
- Foreign unpaid invoices are held at the issue-date rate. Accounting standards revalue them at the balance sheet date. Offer a suggested journal.

## Design

### Tables

| Table | Holds |
|---|---|
| `ledger_accounts` | Company, code, name, type, balance sheet or profit and loss line, optional system key, optional bank account or director |
| `journal_entries` | Company, number, date, kind, status (draft or posted), source type and id, the entry it reverses, who and when |
| `journal_lines` | Entry, account, debit or credit in pence, company |
| `ledger_pending` | Source records that changed and need posting |
| `fixed_assets` | Cost, date, method, useful life, residual value, linked expense, opening depreciation, disposal |
| `fixed_asset_charges` | One row per asset per month, linked to its journal, unique on both |

Rules held by the database, not only the code:

- Each line has a debit or a credit, never both, never negative.
- A posted entry's debits equal its credits (deferred constraint trigger, checked at commit).
- Posted entries can't be edited. A correction is a reversal plus a new entry.
- One live entry per source record (partial unique index).

`journal_lines` carries `company_id`, so the tenant-scope lint rule and joins work as they do elsewhere.

### Keeping the ledger in step

46 files write to the records that need posting. Adding a posting call to each would be easy to miss.

1. A database trigger on each source table adds the record to `ledger_pending`, in the same transaction as the change.
2. One function, `syncLedger(companyId)`, reads each pending record, works out the lines it should have, and compares them with what is posted. If they differ, it posts a reversal and a new entry.
3. It runs after each change (in `mutate`), after webhooks and scheduled jobs, and always before a ledger report loads. So a report is never behind.
4. A daily check recalculates everything and reports any difference.

The same function does the backfill, live posting and repairs, and running it twice changes nothing. A posting failure never stops someone saving an invoice. It leaves the record pending and shows on the report.

Details to handle: take a row lock per company while syncing; skip the trigger when a company itself is being deleted; add the new tables to the demo wipe and company deletion; refuse to post into a locked period except for the first backfill.

### Posting rules

| Record | Debit | Credit |
|---|---|---|
| Invoice issued | Debtors (gross) | Sales (net), VAT |
| Credit note | Sales, VAT | Debtors |
| Client payment | Client money clearing | Debtors |
| Refund to a client | Debtors | Client money clearing |
| Bad debt or bank charge written off | Matching cost | Debtors |
| Exchange loss (a gain is the opposite) | Exchange differences | Debtors |
| Expense paid by the company | Cost (net), VAT | Costs to pay |
| Expense paid by a director | Cost (net), VAT | Director's loan |
| Expense paid by someone else | Cost (net), VAT | Owed to staff |
| Reimbursement paid | Director's loan or owed to staff | Costs to pay |
| Dividend declared | Dividends | Dividends payable |
| Director's loan entry: drawing | Director's loan | Director's money clearing |
| Director's loan entry: paid in | Director's money clearing | Director's loan |
| Bank line, money in | Bank | Where its explanation points |
| Bank line, money out | Where its explanation points | Bank |
| **Bank line with no explanation** | **Suspense for money out** | **Suspense for money in** |

Drafts, void invoices and pending expenses post nothing.

Clearing accounts let a record and its bank line arrive on different days without counting the money twice. They return to nil once matched. What is left in Costs to pay at a date is what the company still owes suppliers.

**What this means for "does it balance":** a double-entry balance sheet always balances. The useful checks become:

- Suspense is nil
- clearing accounts are nil, or fully listed
- the bank account agrees with the statement
- debtors agree with the unpaid invoice list
- director's loan, VAT and corporation tax agree with their own pages

The balance sheet shows these checks at the top, with links to the records behind each one.

### Opening position

Two cases:

1. **No earlier records in Alfa:** the imported trial balance becomes one opening entry at the year end.
2. **Alfa already has the records** (our company): post everything from the first record. When the accountant's trial balance arrives, one adjusting entry at that year end moves each balance from Alfa's figure to theirs. Nothing is deleted, and the entry shows exactly what the accountant changed.

Until then, records from before the accounts start date go to a separate equity account, "Earlier years, to be agreed". They don't enter profit or available dividends, and the balance sheet is marked **Provisional**.

The import needs one more step: mapping each line to an account. Fixed assets must be split into cost and depreciation, and the asset register's total must agree with them.

### Fixed assets

- Straight line or reducing balance, monthly, with a residual value.
- An expense in Equipment over the company's threshold is offered as an asset. Someone confirms; nothing is capitalised automatically.
- Confirming moves the cost from expenses to fixed assets. The expense record itself doesn't change.
- Disposal posts the sale, removes cost and depreciation, and books the gain or loss.
- Tax relief is separate (capital allowances). The register lists additions and disposals for the accountant but doesn't calculate tax.

### Screens and access

- **Reports** gets tabs: Profit and loss, Balance sheet, Trial balance, Account transactions. No new menu item, so nobody's saved menu needs changing.
- Each figure opens its account transactions, then the source record.
- Balance sheet has a date, a comparison with the previous year end, and PDF and CSV downloads. Trial balance has CSV.
- Journals and Fixed assets are linked from Reports.
- View: anyone with `filing:read` (admin, co-founder, accountant, Alfa support).
- Post journals, manage assets and the chart of accounts: a new `ledger:write` permission for admin and accountant.

## Data changes

| Change | Type | Alters existing records? |
|---|---|---|
| New ledger, journal, pending and asset tables | New tables and triggers | No |
| Default chart of accounts per limited company | Data migration, inserts only | No |
| Backfill entries for all history | Data migration, inserts only | No |
| `ledger_account_id`, `director_user_id`, `dividend_payout_id` on `reconciliation_matches` | New empty columns | No |
| `bank_transaction_id` on `director_loan_entries` | New empty column | No |
| Share value and amount paid on `companies` | New empty columns | No |
| Existing "Tax or loan" and "Transfer" explanations | **Someone chooses** VAT, corporation tax, PAYE, loan or the other account. Listed for review, not guessed | Yes, when chosen |
| Director's loan entries that match a bank line | Suggested pairs, confirmed by a person | Yes, when confirmed |
| Equipment over the threshold | Suggested as assets, confirmed by a person | Adds an asset. Profit changes |

### Figures that will change for a live company

Nothing visible changes until step 9 below, except where someone confirms a suggestion.

- **Profit** rises when equipment is capitalised, then falls with depreciation.
- **Available to distribute** changes with profit, and with how earlier years are treated.
- **Corporation tax estimate** must keep using profit before depreciation, less capital allowances, or it will change by accident. Treat this as a test case.
- **Director's loans** should stay the same. Any difference is a bug or a duplicate entry.

### How to roll it out safely

1. Run a read-only preview script on production first (`scripts/sql/ledger-preview.sql`, like the category one). It lists the balances each account would have, the Suspense total and every line in it.
2. Test the backfill on a copy of the production database (a Neon branch).
3. Deploy with the reports hidden behind a per-company switch, and compare with the current pages for two weeks.
4. Turn it on for our company, then for demo companies, then by default before the alpha.
5. To undo it: switch it off. Until step 9 no other page reads the ledger, so its tables can be emptied and rebuilt from the records. Manual journals and assets are the exception and must be kept.

Doing this before the alpha matters: today it is one real company. Afterwards every customer's history needs the same review.

## Pull requests

Each leaves the app working and can be reviewed alone.

1. **Explain money out.** Tax by type, director's loan, dividend, transfer to a chosen account, loan. Same for money in. A "To sort" list for existing entries. Useful on its own.
2. **Ledger tables and posting rules.** Schema, database checks, default accounts, rules as pure functions with unit tests. Nothing visible.
3. **Sync and backfill.** Triggers, `syncLedger`, preview script, data migration, daily check, demo and company deletion.
4. **Trial balance and account transactions**, behind the switch.
5. **Opening position.** Account mapping on import, provisional start, adjusting entry, share capital.
6. **Balance sheet**, with checks, comparison and downloads.
7. **Journals.** Manual, draft, reversing. Suggestions for prepayments, accruals, corporation tax, payroll, card fees and exchange revaluation.
8. **Fixed asset register.** Assets, monthly charges, disposals, suggestions from expenses.
9. **Move other pages to the ledger.** Reserves, safe to pay, forecast, director's loans, year-end pack and AI assistant tools, one at a time, each with a test that old and new figures agree. Then remove the old calculations.

Steps 1 to 6 give a usable provisional trial balance and balance sheet. The year-end figures aren't complete until 7 and 8.

## Tests that matter most

- Any mix of records, in any order, always gives equal debits and credits (generated test data).
- Every create, edit, void, unmatch and delete ends with the same ledger as a rebuild from nothing.
- Two syncs at once, and a record changed during a sync, post once.
- Ledger profit equals the current profit and loss on the year-end test company, before assets and journals.
- Debtors equal the unpaid invoice list, and director's loans equal the current page.
- A record in one company never appears in another's ledger.
- Nothing posts into a locked period.
- An accountant checks the account list, posting rules and balance sheet layout before release.

## Open questions

1. Who can post journals: admin and accountant only (as planned), or co-founders too?
2. Is a tax charge worked out through the year, or only posted at the year end? The plan is an estimate through the year, marked as one.
3. Should these reports be on every plan, or only Premium?
