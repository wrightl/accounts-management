ALTER TABLE "bank_sync_runs" ADD COLUMN "updated" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_sync_runs" ADD COLUMN "changed_for_review" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD COLUMN "bank_revision" jsonb;