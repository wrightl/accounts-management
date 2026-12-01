ALTER TYPE "public"."expense_status" ADD VALUE IF NOT EXISTS 'unpaid';--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "due_date" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "paid_on" date;