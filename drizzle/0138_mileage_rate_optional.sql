ALTER TABLE "companies" ALTER COLUMN "default_mileage_rate_pence" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "companies" ALTER COLUMN "default_mileage_rate_pence" DROP NOT NULL;--> statement-breakpoint
-- The saved rate becomes a limited company's own lower rate; null means HMRC's
-- rate for the journey date (55p from 6 April 2026). Sole traders must use
-- HMRC's rate, 45p was only ever the old column default, and a rate at or
-- above 55p isn't a lower rate, so all of those are cleared. A company that
-- chose a rate below 55p (other than 45p) keeps it.
UPDATE "companies" SET "default_mileage_rate_pence" = NULL
WHERE "entity_type" = 'sole_trader'
   OR "default_mileage_rate_pence" = 45
   OR "default_mileage_rate_pence" >= 55;
