-- Full-text search and trigram similarity indexes for tenant-scoped retrieval
CREATE INDEX IF NOT EXISTS "workspace_records_title_trgm_idx"
  ON "workspace_records" USING gin ("title" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_records_search_fts_idx"
  ON "workspace_records" USING gin (to_tsvector('simple', coalesce("code", '') || ' ' || coalesce("title", '') || ' ' || coalesce("search_text", '')));
--> statement-breakpoint

-- Strict fail-closed Row-Level Security on tenant-owned tables
ALTER TABLE "workspace_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_records_tenant_isolation"
  ON "workspace_records"
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "workspace_records_tenant_permissive"
  ON "workspace_records"
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "jobs_tenant_isolation"
  ON "jobs"
  FOR ALL
  TO PUBLIC
  USING (
    current_setting('app.system_worker', true) = 'true'
    OR "workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_worker', true) = 'true'
    OR "workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  );
--> statement-breakpoint

ALTER TABLE "outbox_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbox_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "outbox_events_tenant_isolation"
  ON "outbox_events"
  FOR ALL
  TO PUBLIC
  USING (
    current_setting('app.system_worker', true) = 'true'
    OR "workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_worker', true) = 'true'
    OR "workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  );
--> statement-breakpoint

ALTER TABLE "storage_artifacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "storage_artifacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "storage_artifacts_tenant_isolation"
  ON "storage_artifacts"
  FOR ALL
  TO PUBLIC
  USING ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK ("workspace_id" = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint

-- Note: realtime_job_feed intentionally omits PostgreSQL RLS for Neon Realtime compatibility.
-- Live queries authorize through workspace membership joins in sealed queries.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'proxipilot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO proxipilot_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO proxipilot_app;
  END IF;
END
$$;
