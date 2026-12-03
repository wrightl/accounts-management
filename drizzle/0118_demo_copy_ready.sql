DROP INDEX "idx_companies_demo_owner";--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "demo_ready_at" timestamp with time zone;--> statement-breakpoint
-- Copies made before this column existed count as finished if their build got
-- as far as the invoices. One cut off before that stays unfinished, and is
-- rebuilt the next time its owner opens it.
UPDATE "companies" SET "demo_ready_at" = "created_at"
WHERE "demo_owner_user_id" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "invoices" WHERE "invoices"."company_id" = "companies"."id");--> statement-breakpoint
-- Two requests racing could have built two copies of the same business for one
-- person. Keep each person's first (a finished one before an unfinished one),
-- and take the owner off the rest so the unique index below can be built. They
-- keep their expiry date, so the daily cron still deletes them.
UPDATE "companies" SET "demo_owner_user_id" = NULL
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id", row_number() OVER (
      PARTITION BY "demo_owner_user_id", "entity_type"
      ORDER BY "demo_ready_at" IS NULL, "created_at", "id"
    ) AS "n"
    FROM "companies"
    WHERE "demo_owner_user_id" IS NOT NULL
  ) AS "ranked"
  WHERE "n" > 1
);--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_companies_demo_owner_entity" ON "companies" USING btree ("demo_owner_user_id","entity_type") WHERE "companies"."demo_owner_user_id" is not null;
