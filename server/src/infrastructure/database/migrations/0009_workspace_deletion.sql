-- Additive migration 0009:
--   Owner-only workspace deletion support across PostgreSQL RLS and runtime grants.
--   Child tables either cascade directly via ON DELETE CASCADE or are explicitly
--   cleared in topological order inside the deletion transaction.

DROP POLICY IF EXISTS "workspaces_delete" ON "workspaces";
--> statement-breakpoint
CREATE POLICY "workspaces_delete" ON "workspaces" FOR DELETE TO PUBLIC USING (
  "id" = app_current_workspace_id()
  AND EXISTS (
    SELECT 1 FROM "memberships" m
     WHERE m."workspace_id" = "workspaces"."id"
       AND m."user_id" = app_current_user_id()
       AND m."role" = 'owner'
  )
);
--> statement-breakpoint

DO $$
DECLARE
  app_role record;
BEGIN
  SELECT rolsuper, rolbypassrls INTO app_role FROM pg_roles WHERE rolname = 'proxipilot_app';
  IF NOT FOUND THEN
    RAISE NOTICE 'proxipilot_app role not present; skipping 0009 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  GRANT DELETE ON "workspaces" TO proxipilot_app;
END
$$;
