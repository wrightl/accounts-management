ALTER TABLE "expenses" ADD COLUMN "home_month" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "home_hours" integer;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "home_weeks" integer;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "home_worker_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_home_worker_id_users_id_fk" FOREIGN KEY ("home_worker_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_expenses_home_claim" ON "expenses" USING btree ("company_id","home_worker_id","home_month") WHERE "expenses"."home_month" is not null;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_home_claim_valid" CHECK (case when "expenses"."home_month" is null
        then "expenses"."home_hours" is null and "expenses"."home_weeks" is null and "expenses"."home_worker_id" is null
        else extract(day from "expenses"."home_month") = 1 and "expenses"."mileage_miles" is null
          and ("expenses"."home_hours" is null or "expenses"."home_weeks" is null)
          and ("expenses"."home_hours" is null or "expenses"."home_hours" >= 25)
          and ("expenses"."home_weeks" is null or "expenses"."home_weeks" between 1 and 4) end);