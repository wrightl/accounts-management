DROP INDEX "idx_companies_demo_owner";--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "demo_ready_at" timestamp with time zone;--> statement-breakpoint
-- Copies made before this column existed were only kept if their build finished.
UPDATE "companies" SET "demo_ready_at" = "created_at" WHERE "demo_owner_user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_companies_demo_owner_entity" ON "companies" USING btree ("demo_owner_user_id","entity_type") WHERE "companies"."demo_owner_user_id" is not null;
