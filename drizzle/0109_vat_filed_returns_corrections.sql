CREATE TABLE IF NOT EXISTS "vat_filed_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"period_key" text NOT NULL,
	"boxes" jsonb,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vat_return_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"source_period_key" text NOT NULL,
	"source_period_start" date NOT NULL,
	"source_period_end" date NOT NULL,
	"period_key" text NOT NULL,
	"net_error_pence" integer NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"filed_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "vat_filed_returns" ADD CONSTRAINT "vat_filed_returns_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "vat_return_corrections" ADD CONSTRAINT "vat_return_corrections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "vat_return_corrections" ADD CONSTRAINT "vat_return_corrections_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_vat_filed_returns_period" ON "vat_filed_returns" USING btree ("company_id","environment","period_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_vat_return_corrections" ON "vat_return_corrections" USING btree ("company_id","environment","source_period_key","period_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vat_return_corrections_period" ON "vat_return_corrections" USING btree ("company_id","environment","period_key");