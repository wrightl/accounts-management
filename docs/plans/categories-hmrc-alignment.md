# Categories aligned with HMRC and standard practice

Planned 20th December 2026. Covers sole traders and limited companies. Landlords (UK property income) are out of scope.

## Why

A review of the expense, bank and other-income categories against HMRC's self-employment expense lines (the SA103 boxes the MTD Self Employment Business API takes) found:

1. 10 of HMRC's 15 expense lines can't be reached from an expense category, because each category maps as a whole to one line and there are only 9 categories.
2. Expenses and bank payments use two different lists that don't line up (Starling's 16 labels against Alfa's 9 categories).
3. Meals mixes allowable subsistence with disallowable client entertainment.
4. Bank interest is sent to HMRC as self-employment income. For a sole trader it is savings income for the main tax return.
5. Refunds are counted as income instead of reducing the cost they refund.
6. Bank payments with a category but no expense record are left out of quarterly updates, and the quarterly update page doesn't say so (only the year-end checks do).
7. Some bank labels aren't expenses at all: Revenue, Tax, Charity.

## Decisions

- **One shared category list** for expenses and money out of the bank, each with a default HMRC line and allowable or disallowable treatment.
- **Expense records stay the books.** A bank label on its own still doesn't count as an expense, which is how the year-end pack and profit and loss work today. A label is now the default category when someone records the payment as an expense, and the quarterly update page warns about payments with no explanation. This avoids counting a cost twice when a payment has both a label and an expense record that isn't matched yet.
- **Existing data is migrated** where the new value is certain. All food and drink, including every Meals expense, becomes Subsistence. The only value someone has to pick is the cost a refund relates to (see "Picking a refund's cost"). Run `scripts/sql/category-changes-preview.sql` on production before merging to see every record affected.
- **Simplified expenses are in scope:** mileage at HMRC's tiered rates and the use-of-home flat rate. Consolidated expenses are dropped: HMRC's current quarterly update direction doesn't offer them for self-employment (see below).

## The shared category list

"Disallowable" is the default. A business can still change the line or treatment for any category on Income tax, Categories, as now.

| Category | HMRC line (`periodExpenses` key) | Default | Replaces or absorbs | Notes |
|---|---|---|---|---|
| Stock and materials | Cost of goods (`costOfGoods`) | Allowable | new | Goods for resale and materials used in work done |
| Construction subcontractors | Payments to subcontractors (`paymentsToSubcontractors`) | Allowable | new | CIS payments only, as HMRC's line is for construction |
| Subcontractors and freelancers | Other expenses (`otherExpenses`) | Allowable | new | Flagged for checking: direct costs of a job can go on cost of goods |
| Staff costs | Wages and staff costs (`wagesAndStaffCosts`) | Allowable | bank `STAFF` | Sole trader's own drawings never go here |
| Travel | Car, van and travel (`carVanTravelExpenses`) | Allowable | expense Travel, bank `TRAVEL` | Trains, flights, taxis, parking, hotels |
| Vehicle and fuel | Car, van and travel | Allowable | new | Actual vehicle costs. Can't be used with Mileage for the same vehicle (warning) |
| Mileage | Car, van and travel | Allowable | mileage claims | Simplified expenses, see below |
| Subsistence | Car, van and travel | Allowable | expense Meals, bank `FOOD_AND_DRINK` | All food and drink |
| Client entertainment | Business entertainment (`businessEntertainmentCosts`) | **Disallowable** | bank `BUSINESS_ENTERTAINMENT` | Disallowable for corporation tax too |
| Rent and rates | Premises running costs (`premisesRunningCosts`) | Allowable | bank `WORKPLACE` | Rent, business rates, coworking |
| Utilities | Premises running costs | Allowable | new | Power, water, heating for business premises |
| Insurance | Premises running costs | Allowable | bank `INSURANCE` | HMRC puts business insurance with rent, rates and power |
| Use of home | Premises running costs | Allowable | new | Flat rate for sole traders, £6 a week allowance for limited companies, see below |
| Repairs and maintenance | Repairs (`maintenanceCosts`) | Allowable | new | Repairs to premises and equipment, not improvements |
| Office | Admin costs (`adminCosts`) | Allowable | expense Office, bank `ADMIN` | Stationery, postage, printing. The current "check rent belongs elsewhere" note goes, as Rent and rates now exists |
| Phone and internet | Admin costs | Allowable | new | |
| Software | Admin costs | Allowable | expense Software, bank `SOFTWARE_AND_SUBSCRIPTIONS` | |
| Marketing | Advertising (`advertisingCosts`) | Allowable | expense Marketing, bank `MARKETING` | |
| Loan interest | Interest on loans (`interestOnBankOtherLoans`) | Allowable | new | Interest only, never capital repayments |
| Bank charges | Finance charges (`financeCharges`) | Allowable | new | Bank, card and payment provider fees |
| Professional fees | Professional fees (`professionalFees`) | Allowable | expense Professional fees, bank `ACCOUNTANCY_FEES` and `PROFESSIONAL_SERVICES` | |
| Equipment | Other expenses (as now) | Allowable | expense Equipment, bank `EQUIPMENT` | Unchanged: on accruals, items over the fixed asset threshold already go to depreciation as disallowable |
| Training | Other expenses | Allowable | expense Training | |
| Subscriptions and memberships | Other expenses | Allowable | new | Trade bodies and professional memberships |
| Charity donations | Other expenses | **Disallowable** | bank `CHARITY` | Sole traders get relief through Gift Aid. Limited companies deduct them separately on the CT600 |
| Other | Other expenses | Allowable | expense Other, bank `OTHER` | Still flagged for checking |
| Tax payments | none | Never an expense | bank `TAX` | Bank only. Income tax, NI, VAT and corporation tax payments. Not offered on expenses |

Bank `REVENUE` is cleared, as revenue is income and is explained through invoice payments or other income.

Custom bank labels stay as they are, except ones that now match a shared category apart from letter case, which are merged into it. They remain labels for analysis only.

### Other-income categories

| Category | Change |
|---|---|
| Interest | Sole traders: left out of the self-employment "other income" sent to HMRC, and shown on the quarterly update page as "report on your main tax return as savings income". Limited companies: unchanged |
| Grant | Unchanged: taxable business income |
| Refund | Gains a "refund of which cost?" choice (a shared category). With one, it reduces that category's expense line in the quarterly update and profit and loss. Without one (all existing records) it stays as other income and is listed for review |
| Other | Unchanged |

Money the owner pays in and loans received already have their own explanations (money put in, tax or loan), so no new income categories are needed.

## Picking a refund's cost

Refunds explained as other income are the only records where someone has to choose a value. Until they do, nothing breaks: the refund stays as other income, exactly as now, so profit is right and only the split between income and expenses is off.

Where the choice is made:

1. **New refunds.** On Transactions, explaining money in as other income with the Refund category shows a second picker, "Refund of", listing the shared expense categories. It is required for new refunds.
2. **Existing refunds.** A "Refunds to sort" card lists each one with its date, payer, amount and a "Refund of" picker, saved row by row or several at once. The card is on:
   - Transactions, as a filter and a banner, so anyone who can explain bank payments can sort them, including limited companies (who have no Income tax pages) and people without income tax access.
   - Each quarterly update page, for refunds in that period, with a link to the same list.
   - The year-end checks, as a new item.
3. **Reminder.** One item on the Today list while any are left, which can be snoozed like other items.

Mileage and Use of home can't be picked, because flat-rate claims are worked out, not paid, so nothing refunds them. A refund in a locked period can't be changed, so it doesn't trigger the Transactions banner or the Today reminder. The filter, the quarterly update page and the year-end checks still show it, and the year-end check says to move the lock date first.

Nothing blocks a quarterly update: the page warns, shows the refunds counted as other income, and lets the person sort them first or send anyway. The save is an `UPDATE` that only sets `refund_category` where it is still empty and the match belongs to the company, so two people sorting the same refund can't overwrite each other.

## Simplified expenses

Rates checked against GOV.UK on 20th December 2026. HMRC's simplified expenses are for sole traders only. Limited companies get the matching tax-free allowances paid to a director or employee.

### Mileage

| Vehicle | Before 6th April 2026 | From 6th April 2026 |
|---|---|---|
| Cars and vans, first 10,000 business miles in the tax year | 45p | **55p** |
| Cars and vans, after 10,000 miles | 25p | 25p |
| Motorcycles | 24p | 24p |
| Bicycles (limited companies only: employee allowance) | 20p | 20p |
| Passenger in the same car (limited companies only) | 5p | 5p |

Sources: [Simplified expenses: vehicles](https://www.gov.uk/simpler-income-tax-simplified-expenses/vehicles-) and [Business travel mileage: rules for tax](https://www.gov.uk/expenses-and-benefits-business-travel-mileage/rules-for-tax).

1. **Rates live in code, by date.** A table of rates with the date each one starts, so the rate comes from the journey date. The next change is one new row. No hard-coded 45p anywhere (today `DEFAULT_MILEAGE_RATE_PENCE` is 45 and every company's saved default is 45).
2. **Vehicle type** (car or van, motorcycle, bicycle) is added to mileage claims. Bicycles only for limited companies, as simplified expenses don't cover them.
3. **The 10,000 mile tier** is counted per person per tax year, for cars and vans only, as motorcycles and bicycles have one rate however many miles. A claim that crosses the limit stays one expense and stores the miles at each rate. Only miles claimed at the full rate use up the 10,000, so it doesn't matter in what order claims are entered, edited or deleted. A rate a limited company types itself applies to every mile. A claim with nobody named as the payer counts towards the owner (sole trader) or whoever recorded it (limited company).
4. **The company setting changes.** Sole traders lose the default rate setting, because simplified expenses must use HMRC's rates. Limited companies keep it only as an optional lower rate, as an employer may pay less than HMRC's rates.
5. **A year-end check** lists a sole trader's Vehicle and fuel costs when they also have Mileage, as HMRC doesn't allow both for the same vehicle. The expense form says so too.
6. **Existing claims aren't changed.** Claims for journeys from 6th April 2026 at less than 55p are listed for review with the shortfall, because some will already have been reimbursed. The preview query lists them ("mileage rate").

### Use of home

Unchanged from what the plan had, and current on GOV.UK:

- Sole traders, by hours worked at home in the month: 25 to 50 hours £10, 51 to 100 hours £18, 101 hours or more £26 ([source](https://www.gov.uk/simpler-income-tax-simplified-expenses/working-from-home)). Phone and internet aren't included, so they are still claimed as actual costs.
- Limited companies, paid to a director or employee: £6 a week, or £26 a month for people paid monthly ([source](https://www.gov.uk/expenses-and-benefits-homeworking)).

How it works in the app:

1. **The expense form asks for the month**, then the hours (sole traders), or the weeks or whole month (limited companies), and works the amount out. "My actual costs" keeps a typed amount, and existing expenses stay as they are.
2. **One flat rate claim per person per month**, enforced by unique indexes. A sole trader's business has one a month whoever is named, because HMRC counts the hours worked at a home once however many people work there.
3. **Four weeks at most.** A fifth would come to more than the £26 monthly rate, so the whole month is claimed instead.
4. **The date** is filled in as the last day of the month, or today while the month is still running, so the claim falls in the right quarter.
5. **No VAT and no receipt.** A sole trader's flat rate can't be linked to a bank payment, as nothing is paid. A company's allowance can.
6. **A year-end check** lists a sole trader's actual use of home costs when they fall in a month also claimed at the flat rate.

### Living at business premises

Not in scope. The flat rates (£350, £500 or £650 a month by number of people) are for businesses like guesthouses and care homes that the app doesn't serve.

### Consolidated expenses: dropped

HMRC's [quarterly update direction](https://www.gov.uk/government/publications/update-notice-for-making-tax-digital-for-income-tax/making-tax-digital-for-income-tax-update-notice) (27th March 2026, made under the Income Tax (Digital Obligations) Regulations 2026) says a sole trader's quarterly update must give totals for each of its income and expense categories. It offers no single expenses total for self-employment. The only choice it gives is for jointly let property.

### Two things the direction shows about the current code

These are outside the category work, but found while checking:

1. **The direction lists 13 expense categories.** It has no depreciation or irrecoverable debts line, and says quarterly updates need no accounting or tax adjustments. The app currently sends depreciation (capital equipment on accruals), irrecoverable debts (write-offs) and disallowable amounts in quarterly updates. HMRC's API may still accept these, so nothing is broken. But they are year-end adjustments, and the cleaner approach is to send capital items as other expenses and keep the adjustments for the year end.
2. **Savings interest is confirmed as outside quarterly updates.** HMRC's [quarterly update guidance](https://www.gov.uk/guidance/use-making-tax-digital-for-income-tax/send-quarterly-updates) treats it as another income source, which supports taking sole trader interest out of "other business income".

## Data migration

The schema migration `drizzle/0139_shared_categories.sql` makes the changes the preview query lists, between dropping the old `expenses_category_known` check and adding the new one, all in the one transaction the migrator runs. Each write is an `UPDATE` with the old value in its `WHERE`, so a second run changes nothing and no rows are created. `tests/integration/migration-0139.test.ts` runs it on old-style data, runs it twice, and checks every row the preview lists ends up as the preview says:

1. Bank `spending_category` and `suggested_category`: Starling labels to shared categories, `REVENUE` cleared (suggestion withdrawn with it).
2. Custom labels matching a shared category apart from case: respelt, then the duplicate custom catalogue row deleted.
3. Payee rules: renamed, `REVENUE` rules deleted.
4. Expenses with `mileage_miles` set: category set to Mileage. A saved HMRC choice for Travel, at a company whose mileage claims were in Travel, is copied to Mileage first, so those claims stay on the same line.
5. Expenses on Meals, bank labels and payee rules for food and drink (Starling's `FOOD_AND_DRINK` and custom Meals labels): set to Subsistence. Custom Meals labels are removed from the catalogue.
6. A saved HMRC choice for Meals is carried over to Subsistence, where those expenses go, so figures already sent to HMRC this year don't change; then the Meals choice is deleted. Future Subsistence expenses at that company follow the same choice until someone changes it on the Income tax categories page.
7. Refund explanations are kept as they are, with no cost chosen yet.

Demo company data is updated in `src/lib/demo` and `src/db/seed-promo-demo.ts` instead.

The `expenses_category_known` check gets the new names in the same migration. The nullable `refund_category` on `reconciliation_matches` comes with the other-income PR.

## Pull requests

Each is small enough to review alone and leaves the app working.

1. **Shared category list and data migration (one PR).** One catalogue in `src/lib/categories/` with name, default line, default treatment, check note, whether it is offered for expenses or bank payments, and whether it is retired. `EXPENSE_CATEGORIES`, `BANK_SPENDING_CATEGORIES` and `DEFAULT_CATEGORY_MAPPING` all read from it. Schema migration for the check constraint. Category pickers on web, mobile API, receipt reading, CSV import, AI suggestions and the assistant's draft tools use it. Pickers are grouped by HMRC area, and sole traders and limited companies see the same list. The data migration above ships in the same PR, so the app never mixes old and new names, and Meals leaves the check constraint at once. Bank imports map Starling's labels onto the shared list as they arrive. Merged after you have run the preview query.
2. **Other income.** Sole trader interest left out of HMRC's figure, refund cost category (column `refund_category`, migration `drizzle/0140_refund_category.sql`, explain form, quarterly summary, profit and loss report, year-end pack), and the "Refunds to sort" list described above. In the year-end pack, a sorted refund stays on the Other income tab as "Refund of <category>", and the profit and loss shows it as "Less: refunds of <category>" under expenses, with a formula over that tab.
3. **Bank payments with no explanation.** A warning on the quarterly update page, which doesn't block sending. Money out in the period with no confirmed match is listed (the first 20, then a link to Transactions), each with "Record as expense", which opens the filled-in expense form and comes back afterwards, or "Not an expense". A payment with a suggested match links to that instead, so a cost isn't recorded twice. Money in with no match shows as a count and total. The bank label is the default category whenever an expense is created from a bank payment. Money out can also be explained as a transfer, or tax or loan, on Transactions one at a time or several together, for sole traders and limited companies.
4. **Mileage tiers and vehicles.** The 25p rate after 10,000 miles and the vehicle type (migration `drizzle/0141_mileage_vehicle_and_tier.sql`, which only adds empty columns). The passenger rate isn't included.
5. **Use of home.** Recorded on the expense form: the month and hours (or weeks) for HMRC's flat rate, or a typed amount for actual costs. A second flat rate claim for the same person and month is refused.

The mileage rate fix ships first, on its own: rates by journey date (55p from 6th April 2026), the rate fixed at HMRC's for sole traders, a limited company's setting turned into an optional lower rate (migration `drizzle/0138_mileage_rate_optional.sql`), and the CSV import working the rate out again on save. Existing claims keep their amounts. PR 4 then adds the 25p tier after 10,000 miles and vehicle types, and PR 5 use of home.

Each PR runs `verify-change`. Rules from `CLAUDE.md` that apply: every query filters on `companyId`; updates carry the old state in their `WHERE`; any cached category data is keyed and tagged by company and expired on change; the refund prompt must reach everyone who could see the old categories, including people without income tax access.

## Open points

1. Companies that saved their own HMRC choice for Meals keep it, now on Subsistence. The preview lists them as "Carried over to Subsistence". If one had chosen business entertainment, its genuine subsistence costs will also be treated that way until someone changes the choice or moves client meals to Client entertainment.
2. Moving all food and drink to Subsistence makes client meals allowable unless someone recategorises them as Client entertainment. That is a judgement for each business, so the Subsistence check note on the Income tax categories page will say so.
