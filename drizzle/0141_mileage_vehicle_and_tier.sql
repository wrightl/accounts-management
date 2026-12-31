ALTER TABLE "expenses" ADD COLUMN "vehicle_type" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "lower_rate_miles" integer;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "lower_rate_pence" integer;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_vehicle_type_known" CHECK ("expenses"."vehicle_type" is null or "expenses"."vehicle_type" in ('car_or_van', 'motorcycle', 'bicycle'));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_lower_rate_miles_within_claim" CHECK (("expenses"."lower_rate_miles" is null) = ("expenses"."lower_rate_pence" is null) and ("expenses"."lower_rate_miles" is null
        or ("expenses"."mileage_miles" is not null and "expenses"."lower_rate_miles" between 1 and "expenses"."mileage_miles" and "expenses"."lower_rate_pence" > 0)));