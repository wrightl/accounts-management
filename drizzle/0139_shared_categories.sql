ALTER TABLE "expenses" DROP CONSTRAINT "expenses_category_known";--> statement-breakpoint
-- Shared categories (docs/plans/categories-hmrc-alignment.md). Each change is
-- listed, record by record, by scripts/sql/category-changes-preview.sql.
-- Every UPDATE names the old value in its WHERE, so running it again changes nothing.

-- 1. All food and drink is Subsistence.
UPDATE "expenses" SET "category" = 'Subsistence' WHERE "category" = 'Meals';--> statement-breakpoint

-- 2. Every mileage claim is filed as Mileage. Claims that had another category, or none, move
--    to Mileage's line (car, van and travel); the preview flags them as changing figures. A company's saved HMRC line choice for Travel,
--    where its mileage claims were, carries over to Mileage first, so its figures don't change.
INSERT INTO "itsa_category_mappings" ("company_id", "category", "line", "disallowable", "updated_by_user_id", "updated_at")
SELECT m."company_id", 'Mileage', m."line", m."disallowable", m."updated_by_user_id", m."updated_at"
FROM "itsa_category_mappings" m
WHERE m."category" = 'Travel'
  AND EXISTS (
    SELECT 1 FROM "expenses" e
    WHERE e."company_id" = m."company_id" AND e."mileage_miles" IS NOT NULL AND e."category" = 'Travel'
  )
ON CONFLICT ("company_id", "category") DO NOTHING;--> statement-breakpoint

UPDATE "expenses" SET "category" = 'Mileage'
WHERE "mileage_miles" IS NOT NULL AND "category" IS DISTINCT FROM 'Mileage';--> statement-breakpoint

-- 3. Starling's labels on bank payments become the shared categories; REVENUE is income, so cleared.
UPDATE "bank_transactions" t SET "spending_category" = m.new_name
FROM (VALUES
  ('ACCOUNTANCY_FEES', 'Professional fees'), ('ADMIN', 'Office'),
  ('BUSINESS_ENTERTAINMENT', 'Client entertainment'), ('CHARITY', 'Charity donations'),
  ('EQUIPMENT', 'Equipment'), ('FOOD_AND_DRINK', 'Subsistence'), ('INSURANCE', 'Insurance'),
  ('MARKETING', 'Marketing'), ('OTHER', 'Other'), ('PROFESSIONAL_SERVICES', 'Professional fees'),
  ('SOFTWARE_AND_SUBSCRIPTIONS', 'Software'), ('STAFF', 'Staff costs'), ('TAX', 'Tax payments'),
  ('TRAVEL', 'Travel'), ('WORKPLACE', 'Rent and rates')
) AS m(old_name, new_name)
WHERE t."spending_category" = m.old_name;--> statement-breakpoint

UPDATE "bank_transactions" SET "spending_category" = NULL WHERE "spending_category" = 'REVENUE';--> statement-breakpoint

-- 4. Custom labels that are a built-in apart from letter case take the built-in spelling,
--    and other spellings of food and drink become Subsistence.
UPDATE "bank_transactions" t SET "spending_category" = b.name
FROM (VALUES
  ('Stock and materials'), ('Construction subcontractors'), ('Subcontractors and freelancers'),
  ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Subsistence'), ('Rent and rates'),
  ('Utilities'), ('Insurance'), ('Repairs and maintenance'), ('Office'), ('Phone and internet'),
  ('Software'), ('Marketing'), ('Client entertainment'), ('Loan interest'), ('Bank charges'),
  ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
  ('Charity donations'), ('Other'), ('Tax payments')
) AS b(name)
WHERE lower(t."spending_category") = lower(b.name) AND t."spending_category" <> b.name
  AND t."spending_category" NOT IN ('ACCOUNTANCY_FEES', 'ADMIN', 'BUSINESS_ENTERTAINMENT', 'CHARITY', 'EQUIPMENT', 'FOOD_AND_DRINK', 'INSURANCE', 'MARKETING', 'OTHER', 'PROFESSIONAL_SERVICES', 'REVENUE', 'SOFTWARE_AND_SUBSCRIPTIONS', 'STAFF', 'TAX', 'TRAVEL', 'WORKPLACE');--> statement-breakpoint

UPDATE "bank_transactions" SET "spending_category" = 'Subsistence'
WHERE lower(trim("spending_category")) IN ('meals', 'food and drink', 'food & drink');--> statement-breakpoint

-- 5. Waiting suggestions with a Starling label; REVENUE suggestions are withdrawn.
UPDATE "bank_transactions" t SET "suggested_category" = m.new_name
FROM (VALUES
  ('ACCOUNTANCY_FEES', 'Professional fees'), ('ADMIN', 'Office'),
  ('BUSINESS_ENTERTAINMENT', 'Client entertainment'), ('CHARITY', 'Charity donations'),
  ('EQUIPMENT', 'Equipment'), ('FOOD_AND_DRINK', 'Subsistence'), ('INSURANCE', 'Insurance'),
  ('MARKETING', 'Marketing'), ('OTHER', 'Other'), ('PROFESSIONAL_SERVICES', 'Professional fees'),
  ('SOFTWARE_AND_SUBSCRIPTIONS', 'Software'), ('STAFF', 'Staff costs'), ('TAX', 'Tax payments'),
  ('TRAVEL', 'Travel'), ('WORKPLACE', 'Rent and rates')
) AS m(old_name, new_name)
WHERE t."suggested_category" = m.old_name;--> statement-breakpoint

UPDATE "bank_transactions"
SET "suggested_category" = NULL, "suggested_category_reason" = NULL, "suggested_category_source" = NULL
WHERE "suggested_category" = 'REVENUE';--> statement-breakpoint

UPDATE "bank_transactions" t SET "suggested_category" = b.name
FROM (VALUES
  ('Stock and materials'), ('Construction subcontractors'), ('Subcontractors and freelancers'),
  ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Subsistence'), ('Rent and rates'),
  ('Utilities'), ('Insurance'), ('Repairs and maintenance'), ('Office'), ('Phone and internet'),
  ('Software'), ('Marketing'), ('Client entertainment'), ('Loan interest'), ('Bank charges'),
  ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
  ('Charity donations'), ('Other'), ('Tax payments')
) AS b(name)
WHERE lower(t."suggested_category") = lower(b.name) AND t."suggested_category" <> b.name
  AND t."suggested_category" NOT IN ('ACCOUNTANCY_FEES', 'ADMIN', 'BUSINESS_ENTERTAINMENT', 'CHARITY', 'EQUIPMENT', 'FOOD_AND_DRINK', 'INSURANCE', 'MARKETING', 'OTHER', 'PROFESSIONAL_SERVICES', 'REVENUE', 'SOFTWARE_AND_SUBSCRIPTIONS', 'STAFF', 'TAX', 'TRAVEL', 'WORKPLACE');--> statement-breakpoint

UPDATE "bank_transactions" SET "suggested_category" = 'Subsistence'
WHERE lower(trim("suggested_category")) IN ('meals', 'food and drink', 'food & drink');--> statement-breakpoint

-- 6. Payee rules: renamed the same way; REVENUE rules removed.
UPDATE "category_rules" r SET "category" = m.new_name
FROM (VALUES
  ('ACCOUNTANCY_FEES', 'Professional fees'), ('ADMIN', 'Office'),
  ('BUSINESS_ENTERTAINMENT', 'Client entertainment'), ('CHARITY', 'Charity donations'),
  ('EQUIPMENT', 'Equipment'), ('FOOD_AND_DRINK', 'Subsistence'), ('INSURANCE', 'Insurance'),
  ('MARKETING', 'Marketing'), ('OTHER', 'Other'), ('PROFESSIONAL_SERVICES', 'Professional fees'),
  ('SOFTWARE_AND_SUBSCRIPTIONS', 'Software'), ('STAFF', 'Staff costs'), ('TAX', 'Tax payments'),
  ('TRAVEL', 'Travel'), ('WORKPLACE', 'Rent and rates')
) AS m(old_name, new_name)
WHERE r."category" = m.old_name;--> statement-breakpoint

UPDATE "category_rules" r SET "category" = b.name
FROM (VALUES
  ('Stock and materials'), ('Construction subcontractors'), ('Subcontractors and freelancers'),
  ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Subsistence'), ('Rent and rates'),
  ('Utilities'), ('Insurance'), ('Repairs and maintenance'), ('Office'), ('Phone and internet'),
  ('Software'), ('Marketing'), ('Client entertainment'), ('Loan interest'), ('Bank charges'),
  ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
  ('Charity donations'), ('Other'), ('Tax payments')
) AS b(name)
WHERE lower(r."category") = lower(b.name) AND r."category" <> b.name
  AND r."category" NOT IN ('ACCOUNTANCY_FEES', 'ADMIN', 'BUSINESS_ENTERTAINMENT', 'CHARITY', 'EQUIPMENT', 'FOOD_AND_DRINK', 'INSURANCE', 'MARKETING', 'OTHER', 'PROFESSIONAL_SERVICES', 'REVENUE', 'SOFTWARE_AND_SUBSCRIPTIONS', 'STAFF', 'TAX', 'TRAVEL', 'WORKPLACE');--> statement-breakpoint

UPDATE "category_rules" SET "category" = 'Subsistence' WHERE lower(trim("category")) IN ('meals', 'food and drink', 'food & drink');--> statement-breakpoint

DELETE FROM "category_rules" WHERE "category" = 'REVENUE';--> statement-breakpoint

-- 7. Custom labels now covered by a built-in leave the company's custom list.
DELETE FROM "bank_spending_categories" c
USING (VALUES
  ('Stock and materials'), ('Construction subcontractors'), ('Subcontractors and freelancers'),
  ('Staff costs'), ('Travel'), ('Vehicle and fuel'), ('Subsistence'), ('Rent and rates'),
  ('Utilities'), ('Insurance'), ('Repairs and maintenance'), ('Office'), ('Phone and internet'),
  ('Software'), ('Marketing'), ('Client entertainment'), ('Loan interest'), ('Bank charges'),
  ('Professional fees'), ('Equipment'), ('Training'), ('Subscriptions and memberships'),
  ('Charity donations'), ('Other'), ('Tax payments')
) AS b(name)
WHERE lower(c."name") = lower(b.name) AND c."name" NOT IN ('ACCOUNTANCY_FEES', 'ADMIN', 'BUSINESS_ENTERTAINMENT', 'CHARITY', 'EQUIPMENT', 'FOOD_AND_DRINK', 'INSURANCE', 'MARKETING', 'OTHER', 'PROFESSIONAL_SERVICES', 'REVENUE', 'SOFTWARE_AND_SUBSCRIPTIONS', 'STAFF', 'TAX', 'TRAVEL', 'WORKPLACE');--> statement-breakpoint

DELETE FROM "bank_spending_categories" WHERE lower(trim("name")) IN ('meals', 'food and drink', 'food & drink');--> statement-breakpoint

-- 8. A company's saved HMRC line choice for Meals now applies to Subsistence, where its
--    Meals expenses went, so figures already sent to HMRC this year don't change. Only where
--    it had Meals expenses: Subsistence is new, so every Subsistence expense came from Meals in
--    step 1. Then the Meals choice goes, as nothing is filed under Meals any more.
INSERT INTO "itsa_category_mappings" ("company_id", "category", "line", "disallowable", "updated_by_user_id", "updated_at")
SELECT m."company_id", 'Subsistence', m."line", m."disallowable", m."updated_by_user_id", m."updated_at"
FROM "itsa_category_mappings" m
WHERE m."category" = 'Meals'
  AND EXISTS (SELECT 1 FROM "expenses" e WHERE e."company_id" = m."company_id" AND e."category" = 'Subsistence')
ON CONFLICT ("company_id", "category") DO NOTHING;--> statement-breakpoint

DELETE FROM "itsa_category_mappings" WHERE "category" = 'Meals';--> statement-breakpoint

ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_known" CHECK ("expenses"."category" is null or "expenses"."category" in (
        'Stock and materials', 'Construction subcontractors', 'Subcontractors and freelancers',
        'Staff costs', 'Travel', 'Vehicle and fuel', 'Mileage', 'Subsistence',
        'Rent and rates', 'Utilities', 'Insurance', 'Use of home', 'Repairs and maintenance',
        'Office', 'Phone and internet', 'Software', 'Marketing', 'Client entertainment',
        'Loan interest', 'Bank charges', 'Professional fees', 'Equipment', 'Training',
        'Subscriptions and memberships', 'Charity donations', 'Other'
      ));