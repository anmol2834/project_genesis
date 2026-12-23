-- 0014_quote_cases_turn_artifacts_and_working_memory.sql
-- Additive schema for:
--   1. Durable quotation request cases (`conversation_cases`) separating working focus from business records
--   2. Per-turn immutable document ownership (`conversation_turn_artifacts`) for accurate history rendering
--   3. Rolling 24-hour expiring working facts (`conversation_working_facts`) with strict UTC cutoffs
--   4. Durable post-commit continuation & async turn jobs (`conversation_continuation_jobs`)
--   5. Additive authorization-method provenance columns on `quote_confirmation_challenges`,
--      `quote_draft_versions`, `quote_reviews`, `conversation_workflow_actions`, and `conversation_threads`
--   6. Fail-closed FORCE ROW LEVEL SECURITY and least-privilege grants for `proxipilot_app`
--
-- Strictly additive & backward-compatible: existing rows remain valid without backfill.

/* ==========================================================================
 * 1. CONVERSATION CASES (DURABLE REQUEST IDENTITY)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_cases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "origin_turn_id" uuid NOT NULL,
  "workflow_id" text NOT NULL,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "state" text NOT NULL DEFAULT 'open',
  "focus_revision" integer NOT NULL DEFAULT 1,
  "case_revision" integer NOT NULL DEFAULT 1,
  "is_focused" boolean NOT NULL DEFAULT true,
  "current_review_id" uuid,
  "source_rfq_job_id" uuid,
  "source_rfq_revision" integer NOT NULL DEFAULT 1,
  "requested_operation" text NOT NULL DEFAULT 'create_quotation',
  "direct_draft_authorized" boolean NOT NULL DEFAULT false,
  "authorization_method" text NOT NULL DEFAULT 'manual_confirm',
  "authorization_evidence_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "expires_at" timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_cases_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conv_cases_ws_wf_uq" UNIQUE ("workspace_id", "workflow_id"),
  CONSTRAINT "conv_cases_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_cases_origin_turn_fk" FOREIGN KEY ("workspace_id", "origin_turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_cases_review_fk" FOREIGN KEY ("workspace_id", "current_review_id")
    REFERENCES "quote_reviews"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conv_cases_rfq_fk" FOREIGN KEY ("workspace_id", "source_rfq_job_id")
    REFERENCES "rfq_jobs"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conv_cases_aud_ck" CHECK ("effective_audience" IN ('buyer', 'internal')),
  CONSTRAINT "conv_cases_state_ck" CHECK ("state" IN (
    'open', 'awaiting_selection', 'awaiting_input', 'review_ready',
    'draft_created', 'completed', 'cancelled', 'expired'
  )),
  CONSTRAINT "conv_cases_auth_method_ck" CHECK ("authorization_method" IN (
    'manual_confirm', 'chat_requested_draft', 'rfq_requested_draft'
  ))
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "conv_cases_focused_thread_aud_uq"
  ON "conversation_cases" ("workspace_id", "thread_id", "effective_audience")
  WHERE "is_focused" = true;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_cases_thread_updated_idx"
  ON "conversation_cases" ("workspace_id", "thread_id", "effective_audience", "updated_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_cases_expires_idx"
  ON "conversation_cases" ("expires_at", "workspace_id")
  WHERE "state" NOT IN ('completed', 'cancelled', 'expired');
--> statement-breakpoint

/* ==========================================================================
 * 2. PER-TURN DOCUMENT OWNERSHIP (`conversation_turn_artifacts`)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_turn_artifacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "owner_turn_id" uuid NOT NULL,
  "case_id" uuid,
  "review_id" uuid NOT NULL,
  "draft_version_id" uuid NOT NULL,
  "action_id" uuid,
  "audience" text NOT NULL DEFAULT 'buyer',
  "generation_source" text NOT NULL DEFAULT 'manual_confirm',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_turn_artifacts_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conv_turn_artifacts_ws_draft_uq" UNIQUE ("workspace_id", "draft_version_id"),
  CONSTRAINT "conv_turn_artifacts_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_turn_artifacts_turn_fk" FOREIGN KEY ("workspace_id", "owner_turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_turn_artifacts_case_fk" FOREIGN KEY ("workspace_id", "case_id")
    REFERENCES "conversation_cases"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conv_turn_artifacts_review_fk" FOREIGN KEY ("workspace_id", "review_id")
    REFERENCES "quote_reviews"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_turn_artifacts_draft_fk" FOREIGN KEY ("workspace_id", "draft_version_id")
    REFERENCES "quote_draft_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_turn_artifacts_aud_ck" CHECK ("audience" IN ('buyer', 'internal')),
  CONSTRAINT "conv_turn_artifacts_src_ck" CHECK ("generation_source" IN (
    'manual_confirm', 'chat_requested_draft', 'rfq_requested_draft', 'legacy_backfill'
  ))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_turn_artifacts_page_join_idx"
  ON "conversation_turn_artifacts" ("workspace_id", "thread_id", "audience", "owner_turn_id", "created_at" ASC);
--> statement-breakpoint

/* ==========================================================================
 * 3. ROLLING 24-HOUR WORKING FACTS (`conversation_working_facts`)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_working_facts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "case_id" uuid,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "field_key" text NOT NULL,
  "line_id" text NOT NULL DEFAULT '',
  "value_json" jsonb NOT NULL,
  "source_kind" text NOT NULL,
  "source_id" text NOT NULL,
  "source_revision" integer NOT NULL DEFAULT 1,
  "evidence_span" jsonb,
  "source_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "status" text NOT NULL DEFAULT 'active',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_working_facts_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_working_facts_case_fk" FOREIGN KEY ("workspace_id", "case_id")
    REFERENCES "conversation_cases"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_working_facts_aud_ck" CHECK ("effective_audience" IN ('buyer', 'internal')),
  CONSTRAINT "conv_working_facts_src_ck" CHECK ("source_kind" IN (
    'chat_turn', 'form_submit', 'rfq_file', 'selection_snapshot', 'derived'
  )),
  CONSTRAINT "conv_working_facts_status_ck" CHECK ("status" IN ('active', 'superseded', 'cleared', 'expired')),
  CONSTRAINT "conv_working_facts_ttl_ck" CHECK ("expires_at" >= "source_at" AND "expires_at" <= "source_at" + interval '24 hours')
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_working_facts_active_read_idx"
  ON "conversation_working_facts" ("workspace_id", "thread_id", "effective_audience", "expires_at" DESC)
  WHERE "status" = 'active';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_working_facts_case_field_idx"
  ON "conversation_working_facts" ("workspace_id", "case_id", "field_key", "line_id")
  WHERE "status" = 'active';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_working_facts_expiry_sweep_idx"
  ON "conversation_working_facts" ("expires_at", "workspace_id");
--> statement-breakpoint

/* ==========================================================================
 * 4. DURABLE CONTINUATION & ASYNC TURN WORK ITEMS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_continuation_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "turn_id" uuid NOT NULL,
  "case_id" uuid,
  "rfq_job_id" uuid,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "job_kind" text NOT NULL,
  "input_revision" integer NOT NULL DEFAULT 1,
  "requested_operation" text NOT NULL DEFAULT 'create_quotation',
  "dedupe_key" text NOT NULL,
  "payload_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "expires_at" timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  "locked_at" timestamptz,
  "completed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_cont_jobs_ws_dedupe_uq" UNIQUE ("workspace_id", "dedupe_key"),
  CONSTRAINT "conv_cont_jobs_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_cont_jobs_turn_fk" FOREIGN KEY ("workspace_id", "turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_cont_jobs_case_fk" FOREIGN KEY ("workspace_id", "case_id")
    REFERENCES "conversation_cases"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conv_cont_jobs_rfq_fk" FOREIGN KEY ("workspace_id", "rfq_job_id")
    REFERENCES "rfq_jobs"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conv_cont_jobs_aud_ck" CHECK ("effective_audience" IN ('buyer', 'internal')),
  CONSTRAINT "conv_cont_jobs_kind_ck" CHECK ("job_kind" IN ('async_turn', 'rfq_continuation', 'draft_pdf_render')),
  CONSTRAINT "conv_cont_jobs_status_ck" CHECK ("status" IN ('queued', 'running', 'completed', 'cancelled', 'failed', 'expired'))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_cont_jobs_claim_idx"
  ON "conversation_continuation_jobs" ("status", "created_at" ASC)
  WHERE "status" IN ('queued', 'running');
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_cont_jobs_expires_idx"
  ON "conversation_continuation_jobs" ("expires_at", "workspace_id");
--> statement-breakpoint

/* ==========================================================================
 * 5. ADDITIVE COLUMNS & INDEXES ON EXISTING TABLES
 * ========================================================================== */

ALTER TABLE "conversation_threads"
  ADD COLUMN IF NOT EXISTS "focused_case_id" uuid,
  ADD COLUMN IF NOT EXISTS "memory_expires_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "conversation_workflow_actions"
  ADD COLUMN IF NOT EXISTS "case_id" uuid,
  ADD COLUMN IF NOT EXISTS "expires_at" timestamptz;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_wf_actions_turn_page_idx"
  ON "conversation_workflow_actions" ("workspace_id", "thread_id", "turn_id", "created_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conv_wf_actions_expiry_idx"
  ON "conversation_workflow_actions" ("expires_at", "workspace_id")
  WHERE "state" = 'proposed' AND "expires_at" IS NOT NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "retrieval_sessions_expires_sweep_idx"
  ON "retrieval_result_sessions" ("expires_at", "workspace_id");
--> statement-breakpoint

ALTER TABLE "quote_reviews"
  ADD COLUMN IF NOT EXISTS "case_id" uuid;
--> statement-breakpoint

ALTER TABLE "quote_confirmation_challenges"
  ADD COLUMN IF NOT EXISTS "authorization_method" text NOT NULL DEFAULT 'manual_confirm',
  ADD COLUMN IF NOT EXISTS "authorization_evidence_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "owner_turn_id" uuid,
  ADD COLUMN IF NOT EXISTS "case_id" uuid;
--> statement-breakpoint

ALTER TABLE "quote_confirmation_challenges" DROP CONSTRAINT IF EXISTS "quote_challenges_auth_method_ck";
--> statement-breakpoint
ALTER TABLE "quote_confirmation_challenges" ADD CONSTRAINT "quote_challenges_auth_method_ck"
  CHECK ("authorization_method" IN ('manual_confirm', 'chat_requested_draft', 'rfq_requested_draft'));
--> statement-breakpoint

ALTER TABLE "quote_draft_versions"
  ADD COLUMN IF NOT EXISTS "authorization_method" text NOT NULL DEFAULT 'manual_confirm',
  ADD COLUMN IF NOT EXISTS "owner_turn_id" uuid,
  ADD COLUMN IF NOT EXISTS "case_id" uuid;
--> statement-breakpoint

ALTER TABLE "quote_draft_versions" DROP CONSTRAINT IF EXISTS "quote_drafts_auth_method_ck";
--> statement-breakpoint
ALTER TABLE "quote_draft_versions" ADD CONSTRAINT "quote_drafts_auth_method_ck"
  CHECK ("authorization_method" IN ('manual_confirm', 'chat_requested_draft', 'rfq_requested_draft'));
--> statement-breakpoint

/* ==========================================================================
 * 6. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'conversation_cases',
    'conversation_turn_artifacts',
    'conversation_working_facts',
    'conversation_continuation_jobs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO PUBLIC USING (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) WITH CHECK (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
  END LOOP;
END
$$;
--> statement-breakpoint

DO $$
DECLARE
  app_role record;
  t text;
BEGIN
  SELECT rolsuper, rolbypassrls INTO app_role FROM pg_roles WHERE rolname = 'proxipilot_app';
  IF NOT FOUND THEN
    RAISE NOTICE 'proxipilot_app role not present; skipping 0014 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'conversation_cases',
    'conversation_turn_artifacts',
    'conversation_working_facts',
    'conversation_continuation_jobs'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO proxipilot_app', t);
  END LOOP;
END
$$;
