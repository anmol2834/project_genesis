-- Additive migration 0007:
--   1. Pre-thread conversation idempotency keys & structured decision ledger + revisioned thread summaries
--   2. Server-owned paginated retrieval result sessions & cursor replay idempotency
--   3. Multi-file RFQ attachment manifests & per-line source coordinates
--   4. Append-only human stock verification observations & atomic current stock projections
--   5. Persisted workspace tax/GST & approval policy settings
--   6. Collaborative quote review worksheets, single-use confirmation challenges,
--      immutable draft versions, and persisted separation-of-duties approvals.
--
-- Backward compatibility:
--   - All changes are strictly additive; existing threads, turns, single-attachment RFQ jobs,
--     and knowledge sources remain readable without backfill.
--   - Every new table carries workspace_id, scoped foreign keys, ENABLE/FORCE ROW LEVEL SECURITY,
--     and least-privilege grants to proxipilot_app.

ALTER TABLE "conversation_threads"
  ADD COLUMN IF NOT EXISTS "summary_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "summary_revision" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "summary_through_ordinal" integer NOT NULL DEFAULT 0;
--> statement-breakpoint

ALTER TABLE "rfq_lines"
  ADD COLUMN IF NOT EXISTS "attachment_id" uuid,
  ADD COLUMN IF NOT EXISTS "source_coordinates" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint

/* ==========================================================================
 * 1. PRE-THREAD IDEMPOTENCY & DURABLE DECISION LEDGER
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_idempotency_keys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "operation" text NOT NULL,
  "request_id" text NOT NULL,
  "request_hash" text NOT NULL,
  "thread_id" uuid,
  "turn_id" uuid,
  "status" text NOT NULL DEFAULT 'claimed',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_idem_ws_op_req_uq" UNIQUE ("workspace_id", "operation", "request_id"),
  CONSTRAINT "conv_idem_status_ck" CHECK ("status" IN ('claimed','completed','failed','cancelled'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conv_idem_ws_created_idx"
  ON "conversation_idempotency_keys" ("workspace_id", "created_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "conversation_decisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "turn_id" uuid,
  "requirement_id" text NOT NULL,
  "decision_key" text NOT NULL,
  "field_key" text NOT NULL,
  "scope_key" text NOT NULL DEFAULT 'thread',
  "status" text NOT NULL DEFAULT 'open',
  "question_text" text,
  "options_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "value_json" jsonb,
  "previous_value_json" jsonb,
  "provenance_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "dependency_version" text NOT NULL DEFAULT '1',
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conv_decisions_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_decisions_ws_thread_key_uq" UNIQUE ("workspace_id", "thread_id", "decision_key"),
  CONSTRAINT "conv_decisions_status_ck" CHECK ("status" IN ('open','answered','skipped','superseded'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conv_decisions_thread_status_idx"
  ON "conversation_decisions" ("workspace_id", "thread_id", "status", "updated_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 2. SERVER-OWNED PAGINATED RESULT SESSIONS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "retrieval_result_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "requirement_key" text NOT NULL,
  "rfq_line_id" uuid,
  "query_text" text NOT NULL,
  "query_fingerprint" text NOT NULL,
  "constraints_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "preference_version" integer NOT NULL DEFAULT 1,
  "catalogue_generation" text NOT NULL DEFAULT '0:0',
  "ranking_version" text NOT NULL DEFAULT 'rrf-v2',
  "ordered_results_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "shown_entity_ids" uuid[] NOT NULL DEFAULT '{}',
  "rejected_entity_ids" uuid[] NOT NULL DEFAULT '{}',
  "selected_entity_ids" uuid[] NOT NULL DEFAULT '{}',
  "next_offset" integer NOT NULL DEFAULT 0,
  "page_size" integer NOT NULL DEFAULT 6,
  "exhausted" boolean NOT NULL DEFAULT false,
  "incomplete" boolean NOT NULL DEFAULT false,
  "frontier_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "page_history_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "revision" integer NOT NULL DEFAULT 1,
  "expires_at" timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "retrieval_sessions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "retrieval_sessions_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "retrieval_sessions_aud_ck" CHECK ("effective_audience" IN ('buyer','internal'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retrieval_sessions_thread_idx"
  ON "retrieval_result_sessions" ("workspace_id", "thread_id", "effective_audience", "updated_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "retrieval_page_idempotency" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "session_id" uuid NOT NULL,
  "cursor_token" text NOT NULL,
  "request_id" text NOT NULL,
  "page_number" integer NOT NULL,
  "response_json" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("workspace_id", "session_id", "cursor_token", "request_id"),
  CONSTRAINT "retrieval_page_idem_session_fk" FOREIGN KEY ("workspace_id", "session_id")
    REFERENCES "retrieval_result_sessions"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint

/* ==========================================================================
 * 3. MULTI-FILE RFQ ATTACHMENT MANIFEST
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "rfq_job_attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "rfq_job_id" uuid NOT NULL,
  "attachment_id" uuid NOT NULL,
  "ordinal" integer NOT NULL,
  "file_name" text NOT NULL,
  "format" text NOT NULL,
  "file_hash" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'parsed',
  "regions_count" integer NOT NULL DEFAULT 0,
  "lines_count" integer NOT NULL DEFAULT 0,
  "unreadable_count" integer NOT NULL DEFAULT 0,
  "ocr_status" text NOT NULL DEFAULT 'not_needed',
  "error_message" text,
  "manifest_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "rfq_job_att_job_fk" FOREIGN KEY ("workspace_id", "rfq_job_id")
    REFERENCES "rfq_jobs"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "rfq_job_att_att_fk" FOREIGN KEY ("workspace_id", "attachment_id")
    REFERENCES "conversation_attachments"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "rfq_job_att_uq" UNIQUE ("workspace_id", "rfq_job_id", "attachment_id"),
  CONSTRAINT "rfq_job_att_status_ck" CHECK ("status" IN ('parsed','partial','failed','rejected')),
  CONSTRAINT "rfq_job_att_ocr_ck" CHECK ("ocr_status" IN ('not_needed','completed','unavailable','failed','mock_test'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_job_att_job_idx"
  ON "rfq_job_attachments" ("workspace_id", "rfq_job_id", "ordinal");
--> statement-breakpoint

/* ==========================================================================
 * 4. APPEND-ONLY HUMAN STOCK VERIFICATION OBSERVATIONS & PROJECTION
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "stock_verification_observations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "entity_id" uuid NOT NULL,
  "variant_code" text NOT NULL DEFAULT '',
  "location" text NOT NULL DEFAULT 'default',
  "basis" text NOT NULL DEFAULT 'available_to_sell',
  "unit" text NOT NULL DEFAULT 'units',
  "quantity" numeric NOT NULL,
  "previous_quantity" numeric,
  "requested_quantity" numeric,
  "source_kind" text NOT NULL DEFAULT 'manual_staff',
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "thread_id" uuid,
  "rfq_line_id" uuid,
  "freshness_hours" integer NOT NULL DEFAULT 24,
  "idempotency_key" text NOT NULL,
  "notes" text,
  "verified_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "stock_obs_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "stock_obs_ws_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "stock_obs_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "stock_obs_qty_ck" CHECK ("quantity" >= 0),
  CONSTRAINT "stock_obs_basis_ck" CHECK ("basis" IN ('available_to_sell','physical_on_hand','service_capacity')),
  CONSTRAINT "stock_obs_source_ck" CHECK ("source_kind" IN ('manual_staff','erp_sync','catalog_import'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_obs_entity_loc_idx"
  ON "stock_verification_observations" ("workspace_id", "entity_id", "location", "verified_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "stock_current_projections" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "entity_id" uuid NOT NULL,
  "location" text NOT NULL DEFAULT 'default',
  "basis" text NOT NULL DEFAULT 'available_to_sell',
  "unit" text NOT NULL DEFAULT 'units',
  "quantity" numeric NOT NULL,
  "source_kind" text NOT NULL DEFAULT 'manual_staff',
  "verified_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "verified_at" timestamptz NOT NULL DEFAULT now(),
  "observation_id" uuid NOT NULL,
  "erp_authoritative_quantity" numeric,
  "erp_observed_at" timestamptz,
  "conflict_flagged" boolean NOT NULL DEFAULT false,
  "freshness_hours" integer NOT NULL DEFAULT 24,
  "revision" integer NOT NULL DEFAULT 1,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("workspace_id", "entity_id", "location", "basis"),
  CONSTRAINT "stock_proj_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "stock_proj_obs_fk" FOREIGN KEY ("workspace_id", "observation_id")
    REFERENCES "stock_verification_observations"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "stock_proj_qty_ck" CHECK ("quantity" >= 0)
);
--> statement-breakpoint

/* ==========================================================================
 * 5. PERSISTED WORKSPACE TAX / GST & APPROVAL POLICY SETTINGS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "workspace_tax_settings" (
  "workspace_id" uuid PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "configured" boolean NOT NULL DEFAULT false,
  "tax_mode" text NOT NULL DEFAULT 'unconfigured',
  "default_rate" numeric,
  "tax_label" text NOT NULL DEFAULT 'Tax unconfirmed',
  "tax_inclusive" boolean NOT NULL DEFAULT false,
  "default_currency" text,
  "approval_threshold_amount" numeric,
  "require_manager_approval" boolean NOT NULL DEFAULT false,
  "enforce_separation_of_duties" boolean NOT NULL DEFAULT true,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

/* ==========================================================================
 * 6. COLLABORATIVE QUOTATION REVIEW, CONFIRMATION & APPROVAL STATE MACHINE
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "quote_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid,
  "rfq_job_id" uuid,
  "buyer_name" text,
  "buyer_scope" text,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "currency" text,
  "status" text NOT NULL DEFAULT 'INTAKE',
  "revision" integer NOT NULL DEFAULT 1,
  "tax_settings_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "terms_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "unresolved_decisions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "totals_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "dependency_versions" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "cancelled_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "quote_reviews_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "quote_reviews_status_ck" CHECK ("status" IN (
    'INTAKE','REVIEWING','AWAITING_DECISIONS','READY_FOR_REVIEW',
    'AWAITING_EXPLICIT_CONFIRMATION','DRAFT_CREATED','CANCELLED'
  )),
  CONSTRAINT "quote_reviews_aud_ck" CHECK ("effective_audience" IN ('buyer','internal'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_reviews_ws_updated_idx"
  ON "quote_reviews" ("workspace_id", "updated_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "quote_review_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "review_id" uuid NOT NULL,
  "ordinal" integer NOT NULL,
  "requirement_text" text NOT NULL,
  "rfq_line_id" uuid,
  "entity_id" uuid,
  "item_code" text,
  "item_title" text,
  "item_kind" text NOT NULL DEFAULT 'product_variant',
  "requested_quantity" numeric,
  "quoted_quantity" numeric,
  "unit" text,
  "billing_basis" text,
  "unit_price" numeric,
  "currency" text,
  "discount_pct" numeric NOT NULL DEFAULT 0,
  "line_subtotal" numeric,
  "stock_status" text NOT NULL DEFAULT 'unknown',
  "stock_observation_id" uuid,
  "price_evidence_id" uuid,
  "source_version_id" uuid,
  "excluded" boolean NOT NULL DEFAULT false,
  "excluded_acknowledged" boolean NOT NULL DEFAULT false,
  "override_reason" text,
  "gap_reason" text,
  "status" text NOT NULL DEFAULT 'needs_decision',
  "metadata_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "quote_review_lines_review_fk" FOREIGN KEY ("workspace_id", "review_id")
    REFERENCES "quote_reviews"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "quote_review_lines_status_ck" CHECK ("status" IN ('verified','conditional','needs_decision','excluded','unresolved'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_review_lines_review_idx"
  ON "quote_review_lines" ("workspace_id", "review_id", "ordinal");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "quote_confirmation_challenges" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "review_id" uuid NOT NULL,
  "actor_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "action" text NOT NULL DEFAULT 'generate_draft',
  "expected_revision" integer NOT NULL,
  "snapshot_digest" text NOT NULL,
  "dependency_versions" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "snapshot_payload" jsonb NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  "idempotency_key" text,
  "draft_version_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "quote_challenges_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "quote_challenges_review_fk" FOREIGN KEY ("workspace_id", "review_id")
    REFERENCES "quote_reviews"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_challenges_review_idx"
  ON "quote_confirmation_challenges" ("workspace_id", "review_id", "created_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "quote_draft_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "review_id" uuid NOT NULL,
  "version_number" integer NOT NULL,
  "draft_code" text NOT NULL,
  "confirmation_challenge_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "buyer_name" text,
  "currency" text,
  "snapshot_digest" text NOT NULL,
  "snapshot_payload" jsonb NOT NULL,
  "totals_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "source_versions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "evidence_refs" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "approval_status" text NOT NULL DEFAULT 'not_required',
  "pdf_object_key" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "quote_drafts_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "quote_drafts_ws_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "quote_drafts_challenge_uq" UNIQUE ("workspace_id", "confirmation_challenge_id"),
  CONSTRAINT "quote_drafts_review_fk" FOREIGN KEY ("workspace_id", "review_id")
    REFERENCES "quote_reviews"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "quote_drafts_challenge_fk" FOREIGN KEY ("workspace_id", "confirmation_challenge_id")
    REFERENCES "quote_confirmation_challenges"("workspace_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "quote_drafts_approval_ck" CHECK ("approval_status" IN ('not_required','pending_approval','approved','rejected','revision_requested','invalidated'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_drafts_ws_created_idx"
  ON "quote_draft_versions" ("workspace_id", "created_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "quote_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "draft_version_id" uuid NOT NULL,
  "requested_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "reviewer_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "policy_reason" text NOT NULL DEFAULT '',
  "decision_note" text,
  "decided_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "quote_approvals_draft_fk" FOREIGN KEY ("workspace_id", "draft_version_id")
    REFERENCES "quote_draft_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "quote_approvals_status_ck" CHECK ("status" IN ('pending','approved','rejected','revision_requested','invalidated'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_approvals_ws_status_idx"
  ON "quote_approvals" ("workspace_id", "status", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 7. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'conversation_idempotency_keys','conversation_decisions',
    'retrieval_result_sessions','retrieval_page_idempotency',
    'rfq_job_attachments',
    'stock_verification_observations','stock_current_projections',
    'workspace_tax_settings',
    'quote_reviews','quote_review_lines','quote_confirmation_challenges',
    'quote_draft_versions','quote_approvals'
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
    RAISE NOTICE 'proxipilot_app role not present; skipping 0007 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'conversation_idempotency_keys','conversation_decisions',
    'retrieval_result_sessions','retrieval_page_idempotency',
    'rfq_job_attachments',
    'stock_verification_observations','stock_current_projections',
    'workspace_tax_settings',
    'quote_reviews','quote_review_lines','quote_confirmation_challenges',
    'quote_draft_versions','quote_approvals'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO proxipilot_app', t);
  END LOOP;
END
$$;
