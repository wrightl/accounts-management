ALTER TABLE "bank_connections" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD COLUMN "next_sync_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_sync_runs" ADD COLUMN "possible_duplicates" integer DEFAULT 0 NOT NULL;