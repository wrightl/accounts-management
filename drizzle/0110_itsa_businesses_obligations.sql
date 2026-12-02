DO $$ BEGIN
 CREATE TYPE "public"."itsa_business_type" AS ENUM('self-employment', 'uk-property', 'foreign-property', 'property-unspecified');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."itsa_obligation_kind" AS ENUM('quarterly', 'final_declaration');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "itsa_businesses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"business_id" text NOT NULL,
	"type_of_business" "itsa_business_type" NOT NULL,
	"trading_name" text,
	"trading_type" text,
	"linked" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "itsa_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"kind" "itsa_obligation_kind" NOT NULL,
	"business_id" text,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"due_date" date NOT NULL,
	"status" "vat_obligation_status" NOT NULL,
	"received_on" date,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "nino" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN IF NOT EXISTS "itsa_qualifying_income" jsonb;--> statement-breakpoint
ALTER TABLE "hmrc_connections" ADD COLUMN IF NOT EXISTS "itsa_synced_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_businesses" ADD CONSTRAINT "itsa_businesses_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_obligations" ADD CONSTRAINT "itsa_obligations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_itsa_businesses_business" ON "itsa_businesses" USING btree ("company_id","environment","business_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_itsa_businesses_linked" ON "itsa_businesses" USING btree ("company_id","environment") WHERE "itsa_businesses"."linked";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_itsa_obligations_due" ON "itsa_obligations" USING btree ("company_id","environment","due_date");