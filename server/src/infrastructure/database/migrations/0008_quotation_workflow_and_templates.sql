-- Additive migration 0008:
--   1. Durable conversation workflow actions & settled receipts (`conversation_workflow_actions`)
--   2. Tenant-scoped private seller branding / logo assets (`workspace_brand_assets`)
--   3. Template selection, buyer/seller quote details & logo state on `quote_reviews`
--   4. Scoped stock freshness/site/shortfall/unit-conflict metadata on `quote_review_lines`
--   5. Automatic durable PDF render lifecycle & cache metadata on `quote_draft_versions`
--
-- Strictly additive & backward-compatible: existing rows remain valid without backfill.

/* ==========================================================================
 * 1. DURABLE CONVERSATION WORKFLOW ACTIONS & RECEIPTS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_workflow_actions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid NOT NULL,
  "turn_id" uuid,
  "review_id" uuid,
  "workflow_id" text NOT NULL,
  "action_kind" text NOT NULL,
  "state" text NOT NULL DEFAULT 'proposed',
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "revision" integer NOT NULL DEFAULT 1,
  "dependency_version" text NOT NULL DEFAULT '1',
  "payload_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "receipt_json" jsonb,
  "idempotency_key" text,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "settled_at" timestamptz,
  CONSTRAINT "conv_wf_actions_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conv_wf_actions_kind_ck" CHECK ("action_kind" IN (
    'select_items','enter_quantities','verify_stock','resolve_shortfall',
    'provide_quote_details','upload_logo','review_quote','download_draft_pdf',
    'recover_legacy_selection'
  )),
  CONSTRAINT "conv_wf_actions_state_ck" CHECK ("state" IN ('proposed','committed','skipped','superseded')),
  CONSTRAINT "conv_wf_actions_aud_ck" CHECK ("effective_audience" IN ('buyer','internal'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conv_wf_actions_thread_state_idx"
  ON "conversation_workflow_actions" ("workspace_id", "thread_id", "state", "updated_at" DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conv_wf_actions_ws_idem_uq"
  ON "conversation_workflow_actions" ("workspace_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint

/* ==========================================================================
 * 2. PRIVATE TENANT BRAND ASSETS (SELLER LOGO)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "workspace_brand_assets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "asset_kind" text NOT NULL DEFAULT 'seller_logo',
  "object_key" text NOT NULL,
  "sha256" text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "width_px" integer NOT NULL,
  "height_px" integer NOT NULL,
  "is_active" boolean NOT NULL DEFAULT true,
  "uploaded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "deleted_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ws_brand_assets_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "ws_brand_assets_kind_ck" CHECK ("asset_kind" IN ('seller_logo','signatory_stamp')),
  CONSTRAINT "ws_brand_assets_mime_ck" CHECK ("content_type" IN ('image/png','image/jpeg','image/webp')),
  CONSTRAINT "ws_brand_assets_dims_ck" CHECK ("size_bytes" > 0 AND "width_px" > 0 AND "height_px" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ws_brand_assets_active_idx"
  ON "workspace_brand_assets" ("workspace_id", "asset_kind", "is_active", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 3. ADDITIVE QUOTE REVIEW, LINE & DRAFT PDF LIFECYCLE COLUMNS
 * ========================================================================== */

ALTER TABLE "quote_reviews"
  ADD COLUMN IF NOT EXISTS "template_id" text NOT NULL DEFAULT '01-executive-letter',
  ADD COLUMN IF NOT EXISTS "template_version" text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS "template_selection_reason" text,
  ADD COLUMN IF NOT EXISTS "template_selection_mode" text NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS "seller_logo_asset_id" uuid,
  ADD COLUMN IF NOT EXISTS "seller_logo_skipped" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "buyer_details_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "seller_overrides_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "locale" text NOT NULL DEFAULT 'en-IN';
--> statement-breakpoint

ALTER TABLE "quote_review_lines"
  ADD COLUMN IF NOT EXISTS "location" text NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS "site_name" text,
  ADD COLUMN IF NOT EXISTS "stock_basis" text,
  ADD COLUMN IF NOT EXISTS "stock_is_stale" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "stock_verified_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "shortfall_resolution" text,
  ADD COLUMN IF NOT EXISTS "unit_conflict_reason" text;
--> statement-breakpoint

ALTER TABLE "quote_draft_versions"
  ADD COLUMN IF NOT EXISTS "template_id" text NOT NULL DEFAULT '01-executive-letter',
  ADD COLUMN IF NOT EXISTS "template_version" text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS "logo_asset_hash" text,
  ADD COLUMN IF NOT EXISTS "locale" text NOT NULL DEFAULT 'en-IN',
  ADD COLUMN IF NOT EXISTS "pdf_status" text NOT NULL DEFAULT 'ready',
  ADD COLUMN IF NOT EXISTS "pdf_sha256" text,
  ADD COLUMN IF NOT EXISTS "pdf_size_bytes" integer,
  ADD COLUMN IF NOT EXISTS "pdf_page_count" integer,
  ADD COLUMN IF NOT EXISTS "pdf_render_ms" integer,
  ADD COLUMN IF NOT EXISTS "pdf_error" text,
  ADD COLUMN IF NOT EXISTS "pdf_attempts" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pdf_rendered_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "pdf_cache_key" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_drafts_pdf_status_idx"
  ON "quote_draft_versions" ("workspace_id", "pdf_status", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 4. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'conversation_workflow_actions',
    'workspace_brand_assets'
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
    RAISE NOTICE 'proxipilot_app role not present; skipping 0008 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'conversation_workflow_actions',
    'workspace_brand_assets'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO proxipilot_app', t);
  END LOOP;
END
$$;
