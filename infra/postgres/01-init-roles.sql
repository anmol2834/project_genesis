-- Repeatable PostgreSQL role and privilege bootstrap for proxipilot.
-- Migrator role owns schema objects & extensions; app role is restricted with NOBYPASSRLS.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'proxipilot_app') THEN
    CREATE ROLE proxipilot_app
      WITH LOGIN
      PASSWORD 'local_app_password'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE proxipilot TO proxipilot_app;
GRANT USAGE ON SCHEMA public TO proxipilot_app;

-- Grant read/write on future objects created by proxipilot_migrator
ALTER DEFAULT PRIVILEGES FOR ROLE proxipilot_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO proxipilot_app;

ALTER DEFAULT PRIVILEGES FOR ROLE proxipilot_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO proxipilot_app;

-- Grant on any pre-existing tables/sequences if re-run
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO proxipilot_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO proxipilot_app;
