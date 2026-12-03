CREATE TYPE "public"."bank_account_source" AS ENUM('csv', 'feed');--> statement-breakpoint
CREATE TYPE "public"."bank_connection_status" AS ENUM('active', 'reauth_required', 'error', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."bank_feed_provider" AS ENUM('plaid');--> statement-breakpoint
CREATE TYPE "public"."bank_sync_trigger" AS ENUM('initial', 'scheduled', 'manual', 'webhook');--> statement-breakpoint
CREATE TABLE "bank_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"provider" "bank_feed_provider" NOT NULL,
	"external_id" text NOT NULL,
	"institution_id" text,
	"institution_name" text,
	"status" "bank_connection_status" DEFAULT 'active' NOT NULL,
	"credentials_sealed" text,
	"sync_cursor" text,
	"consent_expires_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_error_code" text,
	"last_error_message" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	CONSTRAINT "bank_connections_credentials_while_live" CHECK (("bank_connections"."revoked_at" is null) = ("bank_connections"."credentials_sealed" is not null))
);
--> statement-breakpoint
CREATE TABLE "bank_sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"trigger" "bank_sync_trigger" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"fetched" integer DEFAULT 0 NOT NULL,
	"inserted" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"skipped_non_gbp" integer DEFAULT 0 NOT NULL,
	"skipped_before_start" integer DEFAULT 0 NOT NULL,
	"skipped_unlinked" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "source" "bank_account_source" DEFAULT 'csv' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "external_account_id" text;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "account_mask" text;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "feed_start_date" date;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_sync_runs" ADD CONSTRAINT "bank_sync_runs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_sync_runs" ADD CONSTRAINT "bank_sync_runs_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."bank_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bank_connections_company" ON "bank_connections" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_bank_connections_external" ON "bank_connections" USING btree ("provider","external_id");--> statement-breakpoint
CREATE INDEX "idx_bank_sync_runs_company" ON "bank_sync_runs" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "idx_bank_sync_runs_connection" ON "bank_sync_runs" USING btree ("connection_id","started_at");--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."bank_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_bank_accounts_feed_account" ON "bank_accounts" USING btree ("connection_id","external_account_id") WHERE "bank_accounts"."connection_id" is not null;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_feed_account_linked" CHECK (("bank_accounts"."connection_id" is null) or ("bank_accounts"."external_account_id" is not null));