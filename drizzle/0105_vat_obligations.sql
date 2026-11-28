-- Safe to run on a database that already has these objects. This migration was
-- first numbered 0104 on its branch, and preview and local databases applied it
-- under that number before #112 took 0104. Drizzle skips migrations older than
-- the last one a database applied, so a database that ran the old 0104 first
-- also never runs 0104_rate_limit_buckets; its objects are created here too.
DO $$ BEGIN
	CREATE TYPE "public"."vat_obligation_status" AS ENUM('open', 'fulfilled');
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vat_obligations" (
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
ALTER TABLE "hmrc_connections" ADD COLUMN IF NOT EXISTS "vat_obligations_synced_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vat_obligations" ADD CONSTRAINT "vat_obligations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_vat_obligations_period" ON "vat_obligations" USING btree ("company_id","environment","period_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vat_obligations_due" ON "vat_obligations" USING btree ("company_id","environment","due_date");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rate_limit_buckets" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_buckets_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_rate_limit_buckets_window" ON "rate_limit_buckets" USING btree ("window_start");
