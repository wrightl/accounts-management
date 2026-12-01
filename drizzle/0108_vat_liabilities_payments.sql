CREATE TABLE IF NOT EXISTS "vat_liabilities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"type" text NOT NULL,
	"period_start" date,
	"period_end" date,
	"original_amount_pence" integer NOT NULL,
	"outstanding_amount_pence" integer,
	"due_date" date,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vat_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"amount_pence" integer NOT NULL,
	"received_on" date,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hmrc_connections" ADD COLUMN IF NOT EXISTS "vat_account_synced_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "vat_liabilities" ADD CONSTRAINT "vat_liabilities_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "vat_payments" ADD CONSTRAINT "vat_payments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vat_liabilities_company" ON "vat_liabilities" USING btree ("company_id","environment");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vat_payments_company" ON "vat_payments" USING btree ("company_id","environment");