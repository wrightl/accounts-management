CREATE TABLE IF NOT EXISTS "itsa_calculations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"tax_year" text NOT NULL,
	"calculation_id" text NOT NULL,
	"calculation_type" text NOT NULL,
	"triggered_at" timestamp with time zone NOT NULL,
	"triggered_by_user_id" uuid,
	"retrieved_at" timestamp with time zone,
	"summary" jsonb
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_calculations" ADD CONSTRAINT "itsa_calculations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_calculations" ADD CONSTRAINT "itsa_calculations_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_itsa_calculations_calculation" ON "itsa_calculations" USING btree ("company_id","environment","calculation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_itsa_calculations_year" ON "itsa_calculations" USING btree ("company_id","environment","tax_year","triggered_at");