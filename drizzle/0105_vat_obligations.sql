CREATE TYPE "public"."vat_obligation_status" AS ENUM('open', 'fulfilled');--> statement-breakpoint
CREATE TABLE "vat_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"environment" "hmrc_environment" NOT NULL,
	"period_key" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"due_date" date NOT NULL,
	"status" "vat_obligation_status" NOT NULL,
	"received_on" date,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hmrc_connections" ADD COLUMN "vat_obligations_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vat_obligations" ADD CONSTRAINT "vat_obligations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_vat_obligations_period" ON "vat_obligations" USING btree ("company_id","environment","period_key");--> statement-breakpoint
CREATE INDEX "idx_vat_obligations_due" ON "vat_obligations" USING btree ("company_id","environment","due_date");