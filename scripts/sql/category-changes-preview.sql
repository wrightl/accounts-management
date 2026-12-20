-- Preview of the category changes (docs/plans/categories-hmrc-alignment.md).
--
-- Run this against production before merging. It only reads: the transaction
-- is read-only and rolled back at the end, so nothing can be written.
--
--   psql "$DATABASE_URL" -f scripts/sql/category-changes-preview.sql
--
-- One result set comes back. Rows with section "1 summary" count each kind of
-- change across all companies. Rows with section "2 detail" list every record
-- that changes, or that someone will be asked to look at, one per row.
--
-- Columns:
--   area           what is changing (expense, bank payment, payee rule, ...)
--   current_value  the value stored now
--   new_value      the value after the data migration (unchanged when only a review is needed)
--   effect         what it means for the person and for HMRC figures
--
-- Demo companies are left out: their data is rebuilt from code.

BEGIN;
SET TRANSACTION READ ONLY;

WITH
-- Starling's built-in labels and the shared category each one becomes.
-- A null new_name means the label is cleared.
starling_map (old_name, new_name, note) AS (
  VALUES
    ('ACCOUNTANCY_FEES',           'Professional fees',    'Renamed'),
    ('ADMIN',                      'Office',               'Renamed'),
    ('BUSINESS_ENTERTAINMENT',     'Client entertainment', 'Renamed'),
    ('CHARITY',                    'Charity donations',    'Renamed'),
    ('EQUIPMENT',                  'Equipment',            'Renamed'),
    ('FOOD_AND_DRINK',             'Subsistence',          'Renamed: all food and drink is Subsistence'),
    ('INSURANCE',                  'Insurance',            'Renamed'),
    ('MARKETING',                  'Marketing',            'Renamed'),
    ('OTHER',                      'Other',                'Renamed'),
    ('PROFESSIONAL_SERVICES',      'Professional fees',    'Renamed'),
    ('REVENUE',                    NULL,                   'Cleared: revenue is income, not a spending category'),
    ('SOFTWARE_AND_SUBSCRIPTIONS', 'Software',             'Renamed'),
    ('STAFF',                      'Staff costs',          'Renamed'),
    ('TAX',                        'Tax payments',         'Renamed to Tax payments, which is never counted as an expense'),
    ('TRAVEL',                     'Travel',               'Renamed'),
    ('WORKPLACE',                  'Rent and rates',       'Renamed')
),

-- The shared category list after the change, for spotting custom labels that
-- now match a built-in one apart from letter case.
shared (name) AS (
  VALUES
    ('Stock and materials'), ('Construction subcontractors'), ('Subcontractors and freelancers'),
    ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Subsistence'),
    ('Rent and rates'), ('Utilities'), ('Insurance'),
    ('Repairs and maintenance'), ('Office'), ('Phone and internet'), ('Software'),
    ('Client entertainment'), ('Marketing'), ('Loan interest'), ('Bank charges'),
    ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
    ('Charity donations'), ('Other'), ('Tax payments')
),

co AS (
  SELECT id, name, entity_type::text AS entity_type
  FROM companies
  WHERE NOT is_demo
),

tx AS (
  SELECT t.*, a.company_id
  FROM bank_transactions t
  JOIN bank_accounts a ON a.id = t.bank_account_id
),

changes AS (
  -- 1. Expenses filed as Meals move to Subsistence (car, van and travel,
  --    allowable). This is the line Meals already went to by default, so HMRC
  --    figures only change where the company had saved its own choice for
  --    Meals (see 10).
  SELECT co.id AS company_id, co.name AS company_name, co.entity_type,
         'expense category' AS area, 'expenses' AS record_table, e.id AS record_id,
         e.spent_at AS record_date,
         'EXP-' || lpad(e.ref_number::text, 4, '0') || ' ' || e.description AS record_label,
         e.amount_pence,
         e.category AS current_value, 'Subsistence'::text AS new_value,
         'Renamed: all food and drink is Subsistence' AS effect
  FROM expenses e JOIN co ON co.id = e.company_id
  WHERE e.category = 'Meals'

  UNION ALL
  -- 2. Mileage claims move to the new Mileage category, on the same HMRC line
  --    (a company's own choice for Travel is carried over: see 2b).
  SELECT co.id, co.name, co.entity_type,
         'expense category', 'expenses', e.id, e.spent_at,
         'EXP-' || lpad(e.ref_number::text, 4, '0') || ' ' || e.description,
         e.amount_pence,
         e.category, 'Mileage',
         CASE
           WHEN e.category = 'Travel'
             THEN 'Moved to Mileage (simplified expenses). HMRC line unchanged: car, van and travel, or the company''s own choice for Travel (2b)'
           ELSE 'FIGURES CHANGE: was ' || coalesce('in ' || e.category, 'uncategorised')
                || ', so on that HMRC line; now on Mileage''s line, car, van and travel'
         END
  FROM expenses e JOIN co ON co.id = e.company_id
  WHERE e.mileage_miles IS NOT NULL
    AND e.category IS DISTINCT FROM 'Mileage'

  UNION ALL
  -- 2b. A saved HMRC line choice for Travel, at a company whose mileage claims
  --     are in Travel, is carried over to Mileage so those claims stay on the
  --     same line. The Travel choice itself stays.
  SELECT co.id, co.name, co.entity_type,
         'HMRC line choice', 'itsa_category_mappings', im.id, NULL::date,
         im.category, NULL::integer,
         im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END,
         coalesce(mil.line || CASE WHEN mil.disallowable THEN ' (disallowable)' ELSE '' END,
                  im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END),
         CASE
           WHEN mil.id IS NULL THEN 'Carried over to Mileage: figures unchanged. Travel keeps its choice too'
           WHEN mil.line = im.line AND mil.disallowable = im.disallowable
             THEN 'Mileage already has the same choice, so no figures change'
           ELSE 'FIGURES CHANGE: Mileage already has a different saved choice, which these mileage claims will follow'
         END
  FROM itsa_category_mappings im JOIN co ON co.id = im.company_id
  LEFT JOIN itsa_category_mappings mil ON mil.company_id = im.company_id AND mil.category = 'Mileage'
  WHERE im.category = 'Travel'
    AND EXISTS (SELECT 1 FROM expenses e WHERE e.company_id = im.company_id AND e.mileage_miles IS NOT NULL AND e.category = 'Travel')

  UNION ALL
  -- 3. Bank payments with a Starling label: renamed to the shared category.
  --    Bank labels don't feed HMRC figures, so no tax figure changes.
  SELECT co.id, co.name, co.entity_type,
         'bank payment category', 'bank_transactions', tx.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank transaction'),
         tx.amount_pence,
         tx.spending_category, m.new_name, m.note
  FROM tx JOIN co ON co.id = tx.company_id
  JOIN starling_map m ON m.old_name = tx.spending_category

  UNION ALL
  -- 4. Bank payments whose custom label matches a shared category apart from
  --    letter case ("insurance"): spelt the built-in way.
  SELECT co.id, co.name, co.entity_type,
         'bank payment category', 'bank_transactions', tx.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank transaction'),
         tx.amount_pence,
         tx.spending_category, s.name, 'Spelling matched to the built-in category'
  FROM tx JOIN co ON co.id = tx.company_id
  JOIN shared s ON lower(s.name) = lower(tx.spending_category) AND s.name <> tx.spending_category
  WHERE tx.spending_category NOT IN (SELECT old_name FROM starling_map)

  UNION ALL
  -- 4b. Bank payments with a custom Meals label, in any spelling.
  SELECT co.id, co.name, co.entity_type,
         'bank payment category', 'bank_transactions', tx.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank transaction'),
         tx.amount_pence,
         tx.spending_category, 'Subsistence', 'Renamed: all food and drink is Subsistence'
  FROM tx JOIN co ON co.id = tx.company_id
  WHERE lower(trim(tx.spending_category)) IN ('meals', 'food and drink', 'food & drink')

  UNION ALL
  -- 5. Waiting suggestions with a Starling label: renamed the same way.
  SELECT co.id, co.name, co.entity_type,
         'bank suggestion', 'bank_transactions', tx.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank transaction'),
         tx.amount_pence,
         tx.suggested_category, m.new_name,
         CASE WHEN m.new_name IS NULL THEN 'Suggestion withdrawn' ELSE 'Suggestion renamed' END
  FROM tx JOIN co ON co.id = tx.company_id
  JOIN starling_map m ON m.old_name = tx.suggested_category

  UNION ALL
  -- 5b. Waiting suggestions that are a shared category apart from letter case,
  --     or a Meals label: spelt the built-in way.
  SELECT co.id, co.name, co.entity_type,
         'bank suggestion', 'bank_transactions', tx.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank transaction'),
         tx.amount_pence,
         tx.suggested_category,
         CASE WHEN lower(trim(tx.suggested_category)) IN ('meals', 'food and drink', 'food & drink')
              THEN 'Subsistence' ELSE s.name END,
         'Suggestion renamed'
  FROM tx JOIN co ON co.id = tx.company_id
  LEFT JOIN shared s ON lower(s.name) = lower(tx.suggested_category)
  WHERE tx.suggested_category NOT IN (SELECT old_name FROM starling_map)
    AND ((s.name IS NOT NULL AND s.name <> tx.suggested_category)
         OR lower(trim(tx.suggested_category)) IN ('meals', 'food and drink', 'food & drink'))

  UNION ALL
  -- 6. "Always use this category" payee rules with a Starling label.
  SELECT co.id, co.name, co.entity_type,
         'payee rule', 'category_rules', r.id, NULL::date,
         r.payee_label, NULL::integer,
         r.category, m.new_name,
         CASE WHEN m.new_name IS NULL THEN 'Rule removed' ELSE 'Rule renamed' END
  FROM category_rules r JOIN co ON co.id = r.company_id
  JOIN starling_map m ON m.old_name = r.category

  UNION ALL
  -- 6a. Payee rules that are a shared category apart from letter case ("software").
  SELECT co.id, co.name, co.entity_type,
         'payee rule', 'category_rules', r.id, NULL::date,
         r.payee_label, NULL::integer,
         r.category, s.name, 'Rule renamed: spelling matched to the built-in category'
  FROM category_rules r JOIN co ON co.id = r.company_id
  JOIN shared s ON lower(s.name) = lower(r.category) AND s.name <> r.category
  WHERE r.category NOT IN (SELECT old_name FROM starling_map)

  UNION ALL
  -- 6b. Payee rules with a custom Meals label.
  SELECT co.id, co.name, co.entity_type,
         'payee rule', 'category_rules', r.id, NULL::date,
         r.payee_label, NULL::integer,
         r.category, 'Subsistence', 'Rule renamed: all food and drink is Subsistence'
  FROM category_rules r JOIN co ON co.id = r.company_id
  WHERE lower(trim(r.category)) IN ('meals', 'food and drink', 'food & drink')

  UNION ALL
  -- 7. Custom bank labels that duplicate a shared category: removed from the
  --    company's custom list, since the built-in one now covers them.
  SELECT co.id, co.name, co.entity_type,
         'custom bank category', 'bank_spending_categories', b.id, NULL::date,
         b.name, NULL::integer,
         b.name, NULL,
         'Removed from the custom list: now a built-in category (' || s.name || ')'
  FROM bank_spending_categories b JOIN co ON co.id = b.company_id
  JOIN shared s ON lower(s.name) = lower(b.name)
  WHERE b.name NOT IN (SELECT old_name FROM starling_map)

  UNION ALL
  -- 7b. Custom Meals labels: removed, as Subsistence covers them.
  SELECT co.id, co.name, co.entity_type,
         'custom bank category', 'bank_spending_categories', b.id, NULL::date,
         b.name, NULL::integer,
         b.name, NULL,
         'Removed from the custom list: now a built-in category (Subsistence)'
  FROM bank_spending_categories b JOIN co ON co.id = b.company_id
  WHERE lower(trim(b.name)) IN ('meals', 'food and drink', 'food & drink')

  UNION ALL
  -- 8. Bank interest explained as other income at a sole trader: the record
  --    stays, but it leaves self-employment "other income" in quarterly
  --    updates (it goes on the main tax return as savings income).
  SELECT co.id, co.name, co.entity_type,
         'other income', 'reconciliation_matches', rm.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank credit'),
         tx.amount_pence,
         rm.income_category, rm.income_category,
         'No longer sent to HMRC as business income in quarterly updates (savings income instead)'
  FROM reconciliation_matches rm
  JOIN tx ON tx.id = rm.bank_transaction_id
  JOIN co ON co.id = tx.company_id
  WHERE rm.match_type = 'other_income'
    AND lower(trim(rm.income_category)) = 'interest'
    AND co.entity_type = 'sole_trader'

  UNION ALL
  -- 9. Refunds explained as other income: the record stays, but someone is
  --    asked which cost it refunds, so it reduces that expense line instead
  --    of counting as income. Until then it stays as other income.
  SELECT co.id, co.name, co.entity_type,
         'other income', 'reconciliation_matches', rm.id, tx.booked_at,
         coalesce(tx.counterparty, tx.description, tx.reference, 'Bank credit'),
         tx.amount_pence,
         rm.income_category, rm.income_category,
         'Review: pick the cost category it refunds, so it reduces that expense instead of counting as income'
  FROM reconciliation_matches rm
  JOIN tx ON tx.id = rm.bank_transaction_id
  JOIN co ON co.id = tx.company_id
  WHERE rm.match_type = 'other_income'
    AND lower(trim(rm.income_category)) = 'refund'

  UNION ALL
  -- 10. Saved HMRC line choices for Meals. The choice is carried over to
  --     Subsistence, where the Meals expenses go, so the company's figures
  --     stay the same; then the Meals row is deleted. Only if the company
  --     somehow already has a Subsistence choice does Meals' choice give way.
  SELECT co.id, co.name, co.entity_type,
         'HMRC line choice', 'itsa_category_mappings', im.id, NULL::date,
         im.category, NULL::integer,
         im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END,
         coalesce(sub.line || CASE WHEN sub.disallowable THEN ' (disallowable)' ELSE '' END,
                  im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END),
         CASE
           WHEN NOT EXISTS (SELECT 1 FROM expenses e3 WHERE e3.company_id = im.company_id AND e3.category = 'Meals')
             THEN 'Deleted: no Meals expenses, so nothing to carry over and no figures change'
           WHEN sub.id IS NULL
             THEN 'Carried over to Subsistence: figures unchanged. Future Subsistence expenses follow it too ('
                  || (SELECT count(*) FROM expenses e2 WHERE e2.company_id = im.company_id AND e2.category = 'Meals')
                  || ' Meals expenses move)'
           WHEN sub.line = im.line AND sub.disallowable = im.disallowable
             THEN 'Deleted: Subsistence already has the same choice, so no figures change'
           ELSE 'FIGURES CHANGE: Subsistence already has a different saved choice, which its Meals expenses will follow'
         END
  FROM itsa_category_mappings im JOIN co ON co.id = im.company_id
  LEFT JOIN itsa_category_mappings sub ON sub.company_id = im.company_id AND sub.category = 'Subsistence'
  WHERE im.category = 'Meals'

  UNION ALL
  -- 11. Mileage claims for journeys from 6 April 2026 at less than 55p a mile.
  --     HMRC's rate for cars and vans rose from 45p to 55p for the first
  --     10,000 miles. The amounts are NOT changed automatically (some will
  --     already have been reimbursed); each is listed with the shortfall
  --     worked out at 55p, as if inside the first 10,000 miles.
  SELECT co.id, co.name, co.entity_type,
         'mileage rate', 'expenses', e.id, e.spent_at,
         'EXP-' || lpad(e.ref_number::text, 4, '0') || ' ' || e.description
           || ' (' || e.mileage_miles || ' miles, ' || e.status::text || ')',
         e.mileage_miles * (55 - e.mileage_rate_pence),
         e.mileage_rate_pence || 'p a mile', '55p a mile',
         'Review: claimed below HMRC''s rate from 6 April 2026. amount_pence is the shortfall at 55p. Not changed automatically'
  FROM expenses e JOIN co ON co.id = e.company_id
  WHERE e.mileage_miles IS NOT NULL
    AND e.spent_at >= DATE '2026-04-06'
    AND e.mileage_rate_pence < 55

  UNION ALL
  -- 12. The saved default mileage rate (drizzle/0138_mileage_rate_optional.sql).
  --     It becomes a limited company's own lower rate. It is cleared (HMRC's
  --     rate by journey date) for sole traders, for 45p (the old column
  --     default) and for 55p or more. A company rate below 55p, other than
  --     45p, is kept.
  SELECT co.id, co.name, co.entity_type,
         'mileage setting', 'companies', c.id, NULL::date,
         'Default mileage rate', NULL::integer,
         c.default_mileage_rate_pence || 'p a mile',
         CASE WHEN co.entity_type = 'sole_trader'
                OR c.default_mileage_rate_pence = 45
                OR c.default_mileage_rate_pence >= 55
              THEN 'HMRC rate by journey date'
              ELSE c.default_mileage_rate_pence || 'p a mile (kept as the company''s own lower rate)' END,
         CASE WHEN co.entity_type = 'sole_trader'
              THEN 'Cleared: simplified expenses must use HMRC''s rate'
              WHEN c.default_mileage_rate_pence = 45
              THEN 'Cleared: 45p was the old default, so new claims get 55p'
              WHEN c.default_mileage_rate_pence >= 55
              THEN 'Cleared: not lower than HMRC''s rate, so new claims get 55p'
              ELSE 'Kept: new claims use this rate while it is below HMRC''s' END
  FROM companies c JOIN co ON co.id = c.id
  WHERE c.default_mileage_rate_pence IS NOT NULL
)

SELECT '1 summary' AS section,
       NULL::text AS company_name, NULL::text AS entity_type,
       area, NULL::text AS record_table, NULL::uuid AS record_id, NULL::date AS record_date,
       count(DISTINCT company_id) || ' companies, ' || count(*) || ' records' AS record_label,
       sum(amount_pence)::bigint AS amount_pence,
       current_value, new_value, effect
FROM changes
GROUP BY area, current_value, new_value, effect

UNION ALL

SELECT '2 detail',
       company_name, entity_type,
       area, record_table, record_id, record_date,
       record_label, amount_pence::bigint,
       current_value, new_value, effect
FROM changes

ORDER BY section, company_name NULLS FIRST, area, current_value NULLS FIRST, record_date NULLS FIRST;

ROLLBACK;
