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
    ('FOOD_AND_DRINK',             'Meals',                'Renamed to Meals, which is retired: someone picks Subsistence or Client entertainment'),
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
    ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Mileage'), ('Subsistence'),
    ('Rent and rates'), ('Utilities'), ('Insurance'), ('Use of home'),
    ('Repairs and maintenance'), ('Office'), ('Phone and internet'), ('Software'),
    ('Client entertainment'), ('Marketing'), ('Loan interest'), ('Bank charges'),
    ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
    ('Charity donations'), ('Other'), ('Tax payments'), ('Meals')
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
  -- 1. Expenses filed as Meals: the value stays, but Meals is retired and
  --    each one is listed for someone to move to Subsistence or Client
  --    entertainment. HMRC figures only change once they do.
  SELECT co.id AS company_id, co.name AS company_name, co.entity_type,
         'expense category' AS area, 'expenses' AS record_table, e.id AS record_id,
         e.spent_at AS record_date,
         'EXP-' || lpad(e.ref_number::text, 4, '0') || ' ' || e.description AS record_label,
         e.amount_pence,
         e.category AS current_value, e.category AS new_value,
         'Review: Meals is retired. Pick Subsistence (allowable, travel line) or Client entertainment (disallowable)' AS effect
  FROM expenses e JOIN co ON co.id = e.company_id
  WHERE e.category = 'Meals'

  UNION ALL
  -- 2. Mileage claims move to the new Mileage category. Same HMRC line
  --    (car, van and travel) unless the company had remapped their old category.
  SELECT co.id, co.name, co.entity_type,
         'expense category', 'expenses', e.id, e.spent_at,
         'EXP-' || lpad(e.ref_number::text, 4, '0') || ' ' || e.description,
         e.amount_pence,
         e.category, 'Mileage',
         'Moved to Mileage (simplified expenses). HMRC line: car, van and travel'
  FROM expenses e JOIN co ON co.id = e.company_id
  WHERE e.mileage_miles IS NOT NULL
    AND e.category IS DISTINCT FROM 'Mileage'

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
  -- 6. "Always use this category" payee rules with a Starling label.
  SELECT co.id, co.name, co.entity_type,
         'payee rule', 'category_rules', r.id, NULL::date,
         r.payee_label, NULL::integer,
         r.category, m.new_name,
         CASE WHEN m.new_name IS NULL THEN 'Rule removed' ELSE 'Rule renamed' END
  FROM category_rules r JOIN co ON co.id = r.company_id
  JOIN starling_map m ON m.old_name = r.category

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
  -- 10. Saved HMRC line choices for Meals: kept, and still used for any
  --     expense left on Meals, but listed so the company knows.
  SELECT co.id, co.name, co.entity_type,
         'HMRC line choice', 'itsa_category_mappings', im.id, NULL::date,
         im.category, NULL::integer,
         im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END,
         im.line || CASE WHEN im.disallowable THEN ' (disallowable)' ELSE '' END,
         'Kept for expenses still on Meals. New categories start from Alfa''s defaults'
  FROM itsa_category_mappings im JOIN co ON co.id = im.company_id
  WHERE im.category = 'Meals'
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
