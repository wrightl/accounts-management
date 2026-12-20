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
- **Existing data is migrated** where the new value is certain. Where it isn't (Meals, Refund), the value is kept and the record is listed for someone to choose. Run `scripts/sql/category-changes-preview.sql` on production before merging to see every record affected.
- **Simplified expenses are in scope:** mileage at HMRC's tiered rates, the use-of-home flat rate, and consolidated expenses for turnover under £90,000.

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
| Subsistence | Car, van and travel | Allowable | new (half of Meals) | Meals on business trips away from the usual place of work |
| Client entertainment | Business entertainment (`businessEntertainmentCosts`) | **Disallowable** | bank `BUSINESS_ENTERTAINMENT` (other half of Meals) | Disallowable for corporation tax too |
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
| Meals | Car, van and travel (as now) | Allowable (as now) | expense Meals, bank `FOOD_AND_DRINK` | **Retired.** Kept valid so old records still work, not offered for new ones, and listed for review |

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

## Simplified expenses

All three are for sole traders. HMRC's simplified expenses aren't available to limited companies.

1. **Mileage.** Add a vehicle type (car or van, motorcycle) to mileage claims. Cars and vans are 45p a mile for the first 10,000 business miles in the tax year and 25p after. Motorcycles are 24p. The rate is worked out from the person's earlier claims in the same tax year, with the 10,000 mile boundary split across a claim that crosses it. For limited companies the same rates apply as the tax-free mileage allowance paid to a director or employee, so the same calculation is used. A warning shows when a business has both Mileage and Vehicle and fuel costs, as HMRC doesn't allow both for the same vehicle.
2. **Use of home.** A monthly flat-rate entry from hours worked at home: 25 to 50 hours is £10, 51 to 100 is £18, 101 or more is £26. For limited companies the entry is the £6 a week allowance paid to a director or employee instead.
3. **Consolidated expenses.** A setting on Income tax for businesses with turnover under £90,000. When it is on, the quarterly update sends one `consolidatedExpenses` total in place of the separate lines. The page still shows the breakdown. The setting is refused, with an explanation, once turnover for the tax year reaches £90,000.

## Data migration

A data migration (`src/db/data-migrations/0009_shared_categories.ts`) makes the changes the preview query lists. Each write is an `UPDATE` with the old value in its `WHERE` and a filter on the company, so a second run changes nothing and no rows are created:

1. Bank `spending_category` and `suggested_category`: Starling labels to shared categories, `REVENUE` cleared (suggestion withdrawn with it).
2. Custom labels matching a shared category apart from case: respelt, then the duplicate custom catalogue row deleted.
3. Payee rules: renamed, `REVENUE` rules deleted.
4. Expenses with `mileage_miles` set: category set to Mileage.
5. Nothing else changes in place. Expenses on Meals, Refund explanations and saved HMRC choices for Meals are kept and listed for review.

Demo company data is updated in `src/lib/demo` and `src/db/seed-promo-demo.ts` instead.

The schema needs one migration: the `expenses_category_known` check gets the new names, and `reconciliation_matches` gets a nullable `refund_category`. The project denies me edits to `drizzle/meta`, which `npm run db:generate` writes. I'll need you to run that step, or to allow it for this change.

## Pull requests

Each is small enough to review alone and leaves the app working.

1. **Shared category list.** One catalogue in `src/lib/categories/` with name, default line, default treatment, check note, whether it is offered for expenses or bank payments, and whether it is retired. `EXPENSE_CATEGORIES`, `BANK_SPENDING_CATEGORIES` and `DEFAULT_CATEGORY_MAPPING` all read from it. Schema migration for the check constraint. Category pickers on web, mobile API, receipt reading, CSV import, AI suggestions and the assistant's draft tools use it. Meals hidden from pickers. `isKnownBankCategory` and `formatBankCategory` keep accepting old Starling labels until PR 2 is live, so nothing breaks in between.
2. **Data migration** as above, with tests that run it twice and that change a row between the check and the write. Merged after you have run the preview query.
3. **Other income.** Sole trader interest left out of HMRC's figure, refund cost category (column, explain form, summary, profit and loss), review lists for Meals and Refund on the Income tax categories page.
4. **Bank payments with no explanation.** Warning and list on the quarterly update page for money out in the period with no match, each with "Record as expense" that prefills the bank label as the category. Bank label used as the default category whenever an expense is created from a bank payment.
5. **Simplified expenses.** Mileage tiers and vehicle type, use of home flat rate, consolidated expenses setting.

Each PR runs `verify-change`. Rules from `CLAUDE.md` that apply: every query filters on `companyId`; updates carry the old state in their `WHERE`; any cached category data is keyed and tagged by company and expired on change; the Meals and Refund review prompts must reach everyone who could see the old categories, including people without income tax access.

## Open points

1. The `drizzle/meta` step above.
2. Whether to offer an AI suggestion for each Meals expense (Subsistence or Client entertainment) from its description, to make the review quicker. Planned as a follow-up, not part of these PRs.
