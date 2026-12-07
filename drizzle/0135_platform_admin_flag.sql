ALTER TABLE "users" DROP CONSTRAINT "users_platform_admin_detached";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_platform_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Platform access moves from the role to the flag. Operators had no company,
-- so their company role becomes 'pending' until they set one up or join one.
UPDATE "users" SET "is_platform_admin" = true, "role" = 'pending' WHERE "role" = 'platform_admin';--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_not_platform_admin" CHECK ("users"."role" <> 'platform_admin');
