ALTER TABLE "companies" ADD COLUMN "demo_owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "demo_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_demo_owner_user_id_users_id_fk" FOREIGN KEY ("demo_owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_companies_demo_expires" ON "companies" USING btree ("demo_expires_at") WHERE "companies"."demo_expires_at" is not null;--> statement-breakpoint
CREATE INDEX "idx_companies_demo_owner" ON "companies" USING btree ("demo_owner_user_id") WHERE "companies"."demo_owner_user_id" is not null;