-- Phase 5 & 6: Authoritative tenant-scoped customers, transactionally unique
-- quotation display numbers, truthful lifecycle issuance artifacts, private
-- quote notes, and versioned linked document register.
-- Strictly additive & backward-compatible with migrations 0000-0011.

/* ==========================================================================
 * 1. AUTHORITATIVE TENANT-SCOPED CUSTOMERS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "customers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "customer_type" text NOT NULL DEFAULT 'organization', -- organization | individual
  "legal_name" text NOT NULL,
  "trading_name" text,
  "contact_name" text,
  "email" text,
  "phone" text,
  "billing_address" text,
  "shipping_address" text,
  "service_address" text,
  "state_name" text,
  "state_code" text,
  "country" text NOT NULL DEFAULT 'India',
  "tax_id" text,
  "tax_id_verified" boolean NOT NULL DEFAULT false,
  "eligible_price_scope" text, -- null (public/standard) | dealer_net | partner_dealer | contract_*
  "contract_ref" text,
  "is_reusable" boolean NOT NULL DEFAULT true,
  "metadata_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "archived_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_workspace_name_idx"
  ON "customers" ("workspace_id", lower("legal_name"))
  WHERE "archived_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_workspace_tax_id_idx"
  ON "customers" ("workspace_id", upper("tax_id"))
  WHERE "tax_id" IS NOT NULL AND "archived_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_workspace_email_idx"
  ON "customers" ("workspace_id", lower("email"))
  WHERE "email" IS NOT NULL AND "archived_at" IS NULL;
--> statement-breakpoint

/* ==========================================================================
 * 2. TRANSACTIONAL WORKSPACE NUMBERING SEQUENCES (STABLE DISPLAY NUMBERS)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "workspace_number_sequences" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "series_key" text NOT NULL, -- e.g. 'QT'
  "prefix" text NOT NULL DEFAULT 'QT',
  "last_number" integer NOT NULL DEFAULT 1000,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("workspace_id", "series_key")
);
--> statement-breakpoint

/* ==========================================================================
 * 3. ADDITIVE QUOTATION LIFECYCLE, CUSTOMER LINK & ISSUANCE COLUMNS
 * ========================================================================== */

ALTER TABLE "quote_reviews"
  ADD COLUMN IF NOT EXISTS "display_number" text,
  ADD COLUMN IF NOT EXISTS "customer_id" uuid REFERENCES "customers"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "freight_charge_json" jsonb,
  ADD COLUMN IF NOT EXISTS "lifecycle_state" text NOT NULL DEFAULT 'working',
  ADD COLUMN IF NOT EXISTS "parent_review_id" uuid REFERENCES "quote_reviews"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "quote_reviews_ws_display_num_uidx"
  ON "quote_reviews" ("workspace_id", upper("display_number"))
  WHERE "display_number" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_reviews_ws_customer_idx"
  ON "quote_reviews" ("workspace_id", "customer_id")
  WHERE "customer_id" IS NOT NULL;
--> statement-breakpoint

ALTER TABLE "quote_draft_versions"
  ADD COLUMN IF NOT EXISTS "lifecycle_state" text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS "issued_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "issued_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "issued_object_key" text,
  ADD COLUMN IF NOT EXISTS "issued_sha256" text,
  ADD COLUMN IF NOT EXISTS "issued_size_bytes" integer,
  ADD COLUMN IF NOT EXISTS "issued_page_count" integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_drafts_ws_lifecycle_idx"
  ON "quote_draft_versions" ("workspace_id", "lifecycle_state", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 4. PRIVATE MANUAL QUOTE NOTES (SEPARATE FROM SYSTEM AUDIT EVENTS)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "quote_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "review_id" uuid NOT NULL REFERENCES "quote_reviews"("id") ON DELETE CASCADE,
  "draft_id" uuid REFERENCES "quote_draft_versions"("id") ON DELETE SET NULL,
  "author_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "body" text NOT NULL,
  "visibility" text NOT NULL DEFAULT 'internal_only', -- internal_only | team
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_notes_review_idx"
  ON "quote_notes" ("workspace_id", "review_id", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 5. VERSIONED LINKED DOCUMENT REGISTER FOR QUOTATIONS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "quote_linked_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "review_id" uuid NOT NULL REFERENCES "quote_reviews"("id") ON DELETE CASCADE,
  "draft_id" uuid REFERENCES "quote_draft_versions"("id") ON DELETE SET NULL,
  "document_role" text NOT NULL, -- rfq_source | quote_draft_pdf | quote_issued_pdf | purchase_order | proforma | invoice | supporting
  "title" text NOT NULL,
  "file_name" text,
  "object_key" text,
  "sha256" text,
  "size_bytes" integer,
  "version_label" text,
  "audience" text NOT NULL DEFAULT 'internal', -- buyer | internal
  "source_ref_id" uuid, -- optional link to rfq_jobs / conversation_attachments / quote_draft_versions
  "metadata_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_linked_docs_review_idx"
  ON "quote_linked_documents" ("workspace_id", "review_id", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 6. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers',
    'workspace_number_sequences',
    'quote_notes',
    'quote_linked_documents'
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
    RAISE NOTICE 'proxipilot_app role not present; skipping 0012 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'customers',
    'workspace_number_sequences',
    'quote_notes',
    'quote_linked_documents'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO proxipilot_app', t);
  END LOOP;
END
$$;
