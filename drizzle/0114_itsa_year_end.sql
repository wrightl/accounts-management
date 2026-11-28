ALTER TYPE "public"."tax_submission_kind" ADD VALUE IF NOT EXISTS 'itsa_final_declaration';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "itsa_annual_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"tax_year" text NOT NULL,
	"figures" jsonb NOT NULL,
	"nothing_to_add" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_correlation_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "itsa_losses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"business_id" text NOT NULL,
	"tax_year_brought_forward_from" text NOT NULL,
	"loss_pence" integer NOT NULL,
	"hmrc_loss_id" text NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_annual_submissions" ADD CONSTRAINT "itsa_annual_submissions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_annual_submissions" ADD CONSTRAINT "itsa_annual_submissions_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_losses" ADD CONSTRAINT "itsa_losses_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "itsa_losses" ADD CONSTRAINT "itsa_losses_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_itsa_annual_submissions_year" ON "itsa_annual_submissions" USING btree ("company_id","environment","tax_year");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_itsa_losses_year" ON "itsa_losses" USING btree ("company_id","environment","business_id","tax_year_brought_forward_from");