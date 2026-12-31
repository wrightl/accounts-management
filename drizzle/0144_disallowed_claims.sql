ALTER TYPE "public"."expense_status" ADD VALUE 'disallowed';--> statement-breakpoint
DROP INDEX "uniq_expenses_home_claim";--> statement-breakpoint
DROP INDEX "uniq_expenses_home_claim_hours";--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "disallowed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "disallowed_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "disallowed_reason" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "disallowed_from_status" "expense_status";--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_disallowed_by_user_id_users_id_fk" FOREIGN KEY ("disallowed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_expenses_home_claim" ON "expenses" USING btree ("company_id","home_worker_id","home_month") WHERE "expenses"."home_month" is not null and "expenses"."disallowed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_expenses_home_claim_hours" ON "expenses" USING btree ("company_id","home_month") WHERE "expenses"."home_hours" is not null and "expenses"."disallowed_at" is null;