-- Least-privilege database roles (see docs/SECURITY.md).
--
-- alfa_app: what the running app connects as. Read and write rows only.
-- alfa_readonly: emergency read-only access to production.
--
-- The roles carry passwords, so they are created by hand (docs/SECURITY.md),
-- not here. Each grant is skipped when its role does not exist, so local,
-- PGlite and CI databases without the roles still migrate.
--
-- ALTER DEFAULT PRIVILEGES applies to objects the role running migrations
-- creates from now on, so future tables are covered without another grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alfa_app') THEN
    GRANT USAGE ON SCHEMA public TO alfa_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO alfa_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO alfa_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO alfa_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO alfa_app;
  END IF;
END
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alfa_readonly') THEN
    GRANT USAGE ON SCHEMA public TO alfa_readonly;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO alfa_readonly;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT ON TABLES TO alfa_readonly;
  END IF;
END
$$;
