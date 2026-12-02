DO $$ BEGIN
 CREATE TYPE "public"."opening_balance_line_kind" AS ENUM('bank', 'debtors', 'creditors', 'vat', 'corporation_tax', 'paye', 'director_loan', 'share_capital', 'retained_earnings', 'profit_and_loss', 'fixed_assets', 'other_asset', 'other_liability');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opening_balance_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"as_at" date NOT NULL,
	"position" integer NOT NULL,
	"account_name" text NOT NULL,
	"account_code" text,
	"debit_pence" integer DEFAULT 0 NOT NULL,
	"credit_pence" integer DEFAULT 0 NOT NULL,
	"kind" "opening_balance_line_kind" NOT NULL,
	"bank_account_id" uuid,
	"director_user_id" uuid,
	"imported_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_director_user_id_users_id_fk" FOREIGN KEY ("director_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_imported_by_user_id_users_id_fk" FOREIGN KEY ("imported_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_opening_balance_lines_company" ON "opening_balance_lines" USING btree ("company_id","as_at");
