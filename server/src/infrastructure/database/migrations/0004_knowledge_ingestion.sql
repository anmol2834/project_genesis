-- Knowledge ingestion, evidence and indexing (six Knowledge Center categories).
--
-- Tenancy model: every table carries workspace_id, every parent/child link is a
-- composite (workspace_id, id) foreign key, so a row can never reference a row
-- of another workspace even if application code passed the wrong id. RLS below
-- is a second, independent layer for connections that do not bypass it.
--
-- Time model: uploaded_at (when bytes arrived), effective_from/to (when the
-- content applies), approved_at (when a reviewer published it) and observed_at
-- (when a commercial value was reported) are always separate columns.

CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint

CREATE TABLE "knowledge_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "category_slug" text NOT NULL,
  "display_name" text NOT NULL,
  "source_kind" text NOT NULL,
  "visibility" text NOT NULL DEFAULT 'internal_only',
  "business_type" text,
  "pinned" boolean NOT NULL DEFAULT false,
  "tags" text[] NOT NULL DEFAULT '{}',
  "latest_version_number" integer NOT NULL DEFAULT 0,
  "active_version_id" uuid,
  "active_generation" integer NOT NULL DEFAULT 0,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "deleted_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "knowledge_sources_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_sources_category_ck" CHECK ("category_slug" IN
    ('company-info','products-services','policies-sla','coupons-offers','faqs-playbooks','brand-collateral')),
  CONSTRAINT "knowledge_sources_kind_ck" CHECK ("source_kind" IN ('file','manual')),
  CONSTRAINT "knowledge_sources_visibility_ck" CHECK ("visibility" IN ('public','buyer_facing','internal_only')),
  CONSTRAINT "knowledge_sources_business_type_ck" CHECK ("business_type" IS NULL OR "business_type" IN ('product','service','hybrid'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_sources_ws_category_idx" ON "knowledge_sources" ("workspace_id", "category_slug", "updated_at" DESC) WHERE "deleted_at" IS NULL;
--> statement-breakpoint

-- Immutable once written (see trigger): a new upload or edit is a new version.
CREATE TABLE "knowledge_source_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "version_number" integer NOT NULL,
  "format" text NOT NULL,
  "original_file_name" text,
  "content_type" text,
  "object_key" text,
  "size_bytes" bigint,
  "sha256" text,
  "manual_payload" jsonb,
  "visibility" text NOT NULL,
  "uploaded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "uploaded_at" timestamptz NOT NULL DEFAULT now(),
  "effective_from" timestamptz,
  "effective_to" timestamptz,
  "idempotency_key" text,
  "request_hash" text,
  -- Lifecycle columns (the only mutable ones).
  "status" text NOT NULL DEFAULT 'uploaded',
  "approved_at" timestamptz,
  "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "superseded_at" timestamptz,
  "revoked_at" timestamptz,
  CONSTRAINT "knowledge_source_versions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_source_versions_number_uq" UNIQUE ("workspace_id", "source_id", "version_number"),
  CONSTRAINT "knowledge_source_versions_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_source_versions_format_ck" CHECK ("format" IN ('xlsx','xls','csv','pdf','docx','doc','md','txt','manual')),
  CONSTRAINT "knowledge_source_versions_status_ck" CHECK ("status" IN
    ('uploaded','processing','needs_review','published','failed','superseded','revoked')),
  CONSTRAINT "knowledge_source_versions_payload_ck" CHECK (
    ("format" = 'manual' AND "manual_payload" IS NOT NULL AND "object_key" IS NULL)
    OR ("format" <> 'manual' AND "object_key" IS NOT NULL AND "sha256" IS NOT NULL AND "size_bytes" IS NOT NULL)),
  CONSTRAINT "knowledge_source_versions_effective_ck" CHECK ("effective_to" IS NULL OR "effective_from" IS NULL OR "effective_to" >= "effective_from")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_source_versions_idem_uidx" ON "knowledge_source_versions" ("workspace_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_active_version_fk"
  FOREIGN KEY ("workspace_id", "active_version_id") REFERENCES "knowledge_source_versions"("workspace_id", "id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION knowledge_source_versions_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.version_number IS DISTINCT FROM OLD.version_number
     OR NEW.format IS DISTINCT FROM OLD.format
     OR NEW.object_key IS DISTINCT FROM OLD.object_key
     OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.manual_payload IS DISTINCT FROM OLD.manual_payload
     OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.original_file_name IS DISTINCT FROM OLD.original_file_name THEN
    RAISE EXCEPTION 'knowledge source versions are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "knowledge_source_versions_immutable_trg" BEFORE UPDATE ON "knowledge_source_versions"
  FOR EACH ROW EXECUTE FUNCTION knowledge_source_versions_immutable();
--> statement-breakpoint

-- Short-lived upload grants: bytes are received into a private quarantine key
-- and only become a source version after size, signature and checksum checks.
CREATE TABLE "knowledge_uploads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "category_slug" text NOT NULL,
  "file_name" text NOT NULL,
  "format" text NOT NULL,
  "declared_size" bigint NOT NULL,
  "declared_sha256" text,
  "visibility" text NOT NULL,
  "max_bytes" bigint NOT NULL,
  "object_key" text NOT NULL,
  "status" text NOT NULL DEFAULT 'granted',
  "received_size" bigint,
  "received_sha256" text,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "source_id" uuid,
  "source_version_id" uuid,
  "import_id" uuid,
  "tags" text[] NOT NULL DEFAULT '{}',
  "failure_code" text,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "knowledge_uploads_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_uploads_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "knowledge_uploads_status_ck" CHECK ("status" IN ('granted','received','finalized','rejected','expired'))
);
--> statement-breakpoint

CREATE TABLE "knowledge_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "category_slug" text NOT NULL,
  "business_type" text,
  "status" text NOT NULL DEFAULT 'queued',
  "stage" text NOT NULL DEFAULT 'queued',
  "parser_version" text NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "publish_mode" text NOT NULL DEFAULT 'incremental_merge',
  "publish_valid_only" boolean NOT NULL DEFAULT false,
  "source_currency" text,
  "currency_confirmed" boolean NOT NULL DEFAULT false,
  "total_rows" integer NOT NULL DEFAULT 0,
  "total_passages" integer NOT NULL DEFAULT 0,
  "processing_pct" integer NOT NULL DEFAULT 0,
  "error_code" text,
  "error_message" text,
  "layout_fingerprint" text,
  "source_family" text,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "published_at" timestamptz,
  "published_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "knowledge_imports_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_imports_version_uq" UNIQUE ("workspace_id", "source_version_id"),
  CONSTRAINT "knowledge_imports_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_imports_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_imports_status_ck" CHECK ("status" IN
    ('queued','processing','needs_review','ready','publishing','published','failed','superseded')),
  CONSTRAINT "knowledge_imports_mode_ck" CHECK ("publish_mode" IN ('incremental_merge','full_replacement'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_imports_ws_status_idx" ON "knowledge_imports" ("workspace_id", "status", "updated_at" DESC);
--> statement-breakpoint

-- Every inventoried region of the original (sheet table, header band, footer,
-- hidden sheet, merged area, document section, unreadable page) with an outcome.
CREATE TABLE "knowledge_import_regions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "import_id" uuid NOT NULL,
  "region_key" text NOT NULL,
  "kind" text NOT NULL,
  "sheet_name" text,
  "ordinal" integer NOT NULL,
  "header_rows" integer[] NOT NULL DEFAULT '{}',
  "first_row" integer,
  "last_row" integer,
  "row_count" integer NOT NULL DEFAULT 0,
  "category_slug" text NOT NULL,
  "outcome" text NOT NULL DEFAULT 'awaiting_review',
  "reason" text,
  "meta" jsonb NOT NULL DEFAULT '{}',
  CONSTRAINT "knowledge_import_regions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_import_regions_key_uq" UNIQUE ("workspace_id", "import_id", "region_key"),
  CONSTRAINT "knowledge_import_regions_import_fk" FOREIGN KEY ("workspace_id", "import_id")
    REFERENCES "knowledge_imports"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_import_regions_outcome_ck" CHECK ("outcome" IN ('processed','excluded','awaiting_review','unreadable'))
);
--> statement-breakpoint

-- Staged raw content: rows keep an ORDERED cell array (duplicate headers never
-- overwrite each other); passages keep heading ancestry and page/paragraph.
CREATE TABLE "knowledge_staged_units" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "import_id" uuid NOT NULL,
  "region_id" uuid NOT NULL,
  "unit_kind" text NOT NULL,
  "ordinal" integer NOT NULL,
  "source_row" integer,
  "cells" jsonb,
  "text" text,
  "heading_path" text[] NOT NULL DEFAULT '{}',
  "page" integer,
  "paragraph" integer,
  "locator" jsonb NOT NULL DEFAULT '{}',
  "outcome" text NOT NULL DEFAULT 'pending',
  "outcome_reason" text,
  "record_key" text,
  CONSTRAINT "knowledge_staged_units_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_staged_units_ordinal_uq" UNIQUE ("workspace_id", "import_id", "region_id", "ordinal"),
  CONSTRAINT "knowledge_staged_units_region_fk" FOREIGN KEY ("workspace_id", "region_id")
    REFERENCES "knowledge_import_regions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_staged_units_import_fk" FOREIGN KEY ("workspace_id", "import_id")
    REFERENCES "knowledge_imports"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_staged_units_kind_ck" CHECK ("unit_kind" IN ('row','passage')),
  CONSTRAINT "knowledge_staged_units_outcome_ck" CHECK ("outcome" IN
    ('pending','accepted','excluded','invalid','needs_review','published','unchanged'))
);
--> statement-breakpoint

-- One decision per source column: mapped / transform / attribute / ignored / unresolved.
CREATE TABLE "knowledge_import_columns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "import_id" uuid NOT NULL,
  "region_id" uuid NOT NULL,
  "column_ordinal" integer NOT NULL,
  "column_letter" text NOT NULL,
  "header_path" text[] NOT NULL DEFAULT '{}',
  "header_display" text NOT NULL,
  "outcome" text NOT NULL DEFAULT 'unresolved',
  "target_field" text,
  "transform" jsonb,
  "attribute_key" text,
  "attribute_type" text,
  "ignore_reason" text,
  "unit" text,
  "currency" text,
  "basis" text,
  "proposal_origin" text,
  "confident" boolean NOT NULL DEFAULT false,
  "question" text,
  "value_profile" jsonb NOT NULL DEFAULT '{}',
  "decided_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "decided_at" timestamptz,
  CONSTRAINT "knowledge_import_columns_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_import_columns_ordinal_uq" UNIQUE ("workspace_id", "import_id", "region_id", "column_ordinal"),
  CONSTRAINT "knowledge_import_columns_region_fk" FOREIGN KEY ("workspace_id", "region_id")
    REFERENCES "knowledge_import_regions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_import_columns_import_fk" FOREIGN KEY ("workspace_id", "import_id")
    REFERENCES "knowledge_imports"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_import_columns_outcome_ck" CHECK ("outcome" IN ('mapped','transform','attribute','ignored','unresolved'))
);
--> statement-breakpoint

-- Reviewer-approved mapping memory, per workspace + category + layout fingerprint.
CREATE TABLE "knowledge_mapping_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "category_slug" text NOT NULL,
  "business_type" text,
  "source_family" text NOT NULL,
  "layout_fingerprint" text NOT NULL,
  "header_norm" text NOT NULL,
  "column_ordinal" integer NOT NULL,
  "decision" jsonb NOT NULL,
  "value_profile" jsonb NOT NULL DEFAULT '{}',
  "schema_version" integer NOT NULL,
  "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "approved_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "knowledge_mapping_templates_uq" UNIQUE ("workspace_id", "category_slug", "layout_fingerprint", "column_ordinal")
);
--> statement-breakpoint
CREATE INDEX "knowledge_mapping_templates_header_idx" ON "knowledge_mapping_templates" ("workspace_id", "category_slug", "header_norm");
--> statement-breakpoint

CREATE TABLE "knowledge_review_issues" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "import_id" uuid NOT NULL,
  "issue_key" text NOT NULL,
  "severity" text NOT NULL,
  "code" text NOT NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "column_id" uuid,
  "row_count" integer NOT NULL DEFAULT 0,
  "locators" jsonb NOT NULL DEFAULT '[]',
  "resolved_at" timestamptz,
  "resolved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "resolution" text,
  CONSTRAINT "knowledge_review_issues_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_review_issues_key_uq" UNIQUE ("workspace_id", "import_id", "issue_key"),
  CONSTRAINT "knowledge_review_issues_import_fk" FOREIGN KEY ("workspace_id", "import_id")
    REFERENCES "knowledge_imports"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_review_issues_severity_ck" CHECK ("severity" IN ('blocking_error','warning'))
);
--> statement-breakpoint

-- Exact locator for every approved value: cell, passage or manual field.
CREATE TABLE "knowledge_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "import_id" uuid,
  "staged_unit_id" uuid,
  "locator_type" text NOT NULL,
  "sheet_name" text,
  "region_key" text,
  "cell_address" text,
  "row_ordinal" integer,
  "column_ordinal" integer,
  "header_path" text[] NOT NULL DEFAULT '{}',
  "page" integer,
  "paragraph" integer,
  "heading_path" text[] NOT NULL DEFAULT '{}',
  "field_key" text,
  "raw_value" text,
  "raw_type" text NOT NULL DEFAULT 'string',
  "display_value" text,
  "normalized_value" text,
  "decision_note" text NOT NULL DEFAULT '',
  "visibility" text NOT NULL,
  "reviewed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "reviewed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "knowledge_evidence_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_evidence_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_evidence_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_evidence_import_fk" FOREIGN KEY ("workspace_id", "import_id")
    REFERENCES "knowledge_imports"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_evidence_locator_ck" CHECK ("locator_type" IN ('cell','passage','manual_field'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_evidence_version_idx" ON "knowledge_evidence" ("workspace_id", "source_version_id");
--> statement-breakpoint

-- Approved entities: product family / variant, service offering, clause, offer,
-- FAQ, playbook step, brand block, company profile. entity_key is the
-- workspace-approved identity (SKU, service code, clause path ...), as text.
CREATE TABLE "knowledge_entities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "category_slug" text NOT NULL,
  "entity_kind" text NOT NULL,
  "entity_key" text NOT NULL,
  "parent_entity_id" uuid,
  "title" text NOT NULL,
  "summary" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'active',
  "visibility" text NOT NULL,
  "audience" text NOT NULL DEFAULT 'all',
  "language" text NOT NULL DEFAULT 'en',
  "attributes" jsonb NOT NULL DEFAULT '{}',
  "owner_source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "evidence_id" uuid,
  "approved_at" timestamptz NOT NULL DEFAULT now(),
  "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "archived_at" timestamptz,
  CONSTRAINT "knowledge_entities_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_entities_key_uq" UNIQUE ("workspace_id", "entity_kind", "entity_key"),
  CONSTRAINT "knowledge_entities_parent_fk" FOREIGN KEY ("workspace_id", "parent_entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE SET NULL ("parent_entity_id"),
  CONSTRAINT "knowledge_entities_source_fk" FOREIGN KEY ("workspace_id", "owner_source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_entities_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id"),
  CONSTRAINT "knowledge_entities_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id"),
  CONSTRAINT "knowledge_entities_kind_ck" CHECK ("entity_kind" IN
    ('company_profile','product_family','product_variant','service_offering','policy_clause','offer','faq','playbook_step','brand_block','reference_passage')),
  CONSTRAINT "knowledge_entities_status_ck" CHECK ("status" IN ('active','archived')),
  CONSTRAINT "knowledge_entities_visibility_ck" CHECK ("visibility" IN ('public','buyer_facing','internal_only'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_entities_ws_kind_idx" ON "knowledge_entities" ("workspace_id", "entity_kind", "status", "id");
--> statement-breakpoint
CREATE INDEX "knowledge_entities_parent_idx" ON "knowledge_entities" ("workspace_id", "parent_entity_id", "id") WHERE "parent_entity_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "knowledge_entities_source_idx" ON "knowledge_entities" ("workspace_id", "owner_source_id");
--> statement-breakpoint
CREATE INDEX "knowledge_entities_title_trgm_idx" ON "knowledge_entities" USING gin ("title" gin_trgm_ops);
--> statement-breakpoint

-- Typed facts. Blank, unknown, explicit zero and invalid are separate states;
-- ranges keep both endpoints, inclusivity and qualifier (min / typical / up_to).
CREATE TABLE "knowledge_facts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "entity_id" uuid NOT NULL,
  "field_key" text NOT NULL,
  "value_state" text NOT NULL,
  "value_text" text,
  "value_numeric" numeric,
  "range_min" numeric,
  "range_max" numeric,
  "min_inclusive" boolean,
  "max_inclusive" boolean,
  "qualifier" text,
  "unit" text,
  "currency" text,
  "basis" text,
  "conditions" jsonb NOT NULL DEFAULT '{}',
  "visibility" text NOT NULL,
  "is_current" boolean NOT NULL DEFAULT true,
  "source_version_id" uuid NOT NULL,
  "evidence_id" uuid NOT NULL,
  "effective_from" timestamptz,
  "effective_to" timestamptz,
  "approved_at" timestamptz NOT NULL DEFAULT now(),
  "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "superseded_at" timestamptz,
  CONSTRAINT "knowledge_facts_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_facts_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_facts_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id"),
  CONSTRAINT "knowledge_facts_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id"),
  CONSTRAINT "knowledge_facts_state_ck" CHECK ("value_state" IN ('value','zero','blank','unknown','invalid')),
  CONSTRAINT "knowledge_facts_qualifier_ck" CHECK ("qualifier" IS NULL OR "qualifier" IN ('exact','min','typical','up_to','range','approx')),
  CONSTRAINT "knowledge_facts_zero_ck" CHECK ("value_state" <> 'zero' OR "value_numeric" = 0),
  CONSTRAINT "knowledge_facts_blank_ck" CHECK ("value_state" NOT IN ('blank','unknown') OR "value_numeric" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_facts_current_uidx" ON "knowledge_facts" ("workspace_id", "entity_id", "field_key") WHERE "is_current";
--> statement-breakpoint
CREATE INDEX "knowledge_facts_numeric_idx" ON "knowledge_facts" ("workspace_id", "field_key", "value_numeric") WHERE "is_current";
--> statement-breakpoint
CREATE INDEX "knowledge_facts_range_idx" ON "knowledge_facts" ("workspace_id", "field_key", "range_min", "range_max") WHERE "is_current";
--> statement-breakpoint

-- Dated commercial observations: what a source reported at a time. Price is an
-- exact decimal with currency and basis; stock kinds stay distinct.
CREATE TABLE "knowledge_commercial_observations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "entity_id" uuid NOT NULL,
  "observation_kind" text NOT NULL,
  "value_state" text NOT NULL,
  "amount" numeric(20,4),
  "currency" text,
  "quantity" numeric(20,4),
  "unit" text,
  "basis" text,
  "price_list_scope" text,
  "buyer_scope" text,
  "min_quantity" numeric(20,4),
  "location" text,
  "reservations_deducted" boolean,
  "valid_from" timestamptz,
  "valid_to" timestamptz,
  "observed_at" timestamptz NOT NULL,
  "visibility" text NOT NULL,
  "is_current" boolean NOT NULL DEFAULT true,
  "source_version_id" uuid NOT NULL,
  "evidence_id" uuid NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "knowledge_commercial_observations_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_commercial_observations_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_commercial_observations_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id"),
  CONSTRAINT "knowledge_commercial_observations_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id"),
  CONSTRAINT "knowledge_commercial_observations_kind_ck" CHECK ("observation_kind" IN
    ('price','stock_physical','stock_reserved','stock_sellable','service_capacity')),
  CONSTRAINT "knowledge_commercial_observations_state_ck" CHECK ("value_state" IN ('value','zero','unknown')),
  CONSTRAINT "knowledge_commercial_observations_price_ck" CHECK (
    "observation_kind" <> 'price' OR "value_state" = 'unknown' OR ("amount" IS NOT NULL AND "currency" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "knowledge_commercial_observations_lookup_idx" ON "knowledge_commercial_observations"
  ("workspace_id", "entity_id", "observation_kind", "observed_at" DESC) WHERE "is_current";
--> statement-breakpoint
CREATE INDEX "knowledge_commercial_observations_amount_idx" ON "knowledge_commercial_observations"
  ("workspace_id", "observation_kind", "currency", "basis", "amount") WHERE "is_current";
--> statement-breakpoint

-- Approved aliases. Generated aliases help discovery only (never evidence).
CREATE TABLE "knowledge_aliases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "entity_id" uuid NOT NULL,
  "alias" text NOT NULL,
  "alias_norm" text NOT NULL,
  "origin" text NOT NULL,
  "evidence_id" uuid,
  CONSTRAINT "knowledge_aliases_uq" UNIQUE ("workspace_id", "entity_id", "alias_norm"),
  CONSTRAINT "knowledge_aliases_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_aliases_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id"),
  CONSTRAINT "knowledge_aliases_origin_ck" CHECK ("origin" IN ('source','reviewer','generated'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_aliases_norm_idx" ON "knowledge_aliases" ("workspace_id", "alias_norm");
--> statement-breakpoint
CREATE INDEX "knowledge_aliases_trgm_idx" ON "knowledge_aliases" USING gin ("alias_norm" gin_trgm_ops);
--> statement-breakpoint

CREATE TABLE "knowledge_publications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "import_id" uuid,
  "mode" text NOT NULL,
  "generation" integer NOT NULL,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "expected_revision" integer,
  "inserted_count" integer NOT NULL DEFAULT 0,
  "updated_count" integer NOT NULL DEFAULT 0,
  "unchanged_count" integer NOT NULL DEFAULT 0,
  "archived_count" integer NOT NULL DEFAULT 0,
  "excluded_count" integer NOT NULL DEFAULT 0,
  "published_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "published_at" timestamptz NOT NULL DEFAULT now(),
  "result" jsonb NOT NULL DEFAULT '{}',
  CONSTRAINT "knowledge_publications_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_publications_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "knowledge_publications_generation_uq" UNIQUE ("workspace_id", "source_id", "generation"),
  CONSTRAINT "knowledge_publications_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_publications_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint

-- Search projections. One chunk per approved unit and projection (buyer vs
-- internal). generation ties a chunk set to one publication of its source.
CREATE TABLE "knowledge_chunks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "generation" integer NOT NULL,
  "entity_id" uuid,
  "evidence_id" uuid,
  "chunk_key" text NOT NULL,
  "projection" text NOT NULL,
  "audience" text NOT NULL DEFAULT 'all',
  "language" text NOT NULL DEFAULT 'en',
  "content" text NOT NULL,
  "content_hash" text NOT NULL,
  "preprocessing_version" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "activated_at" timestamptz,
  "revoked_at" timestamptz,
  CONSTRAINT "knowledge_chunks_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_chunks_key_uq" UNIQUE ("workspace_id", "source_id", "generation", "chunk_key"),
  CONSTRAINT "knowledge_chunks_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_chunks_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_chunks_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_chunks_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_chunks_projection_ck" CHECK ("projection" IN ('buyer','internal')),
  CONSTRAINT "knowledge_chunks_status_ck" CHECK ("status" IN ('pending','embedded','active','superseded','revoked','failed'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_chunks_read_idx" ON "knowledge_chunks" ("workspace_id", "status", "projection") WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX "knowledge_chunks_fts_idx" ON "knowledge_chunks" USING gin (to_tsvector('simple', "content"));
--> statement-breakpoint

-- One vector per (chunk, model). Different models are never compared because
-- every similarity query filters on model + dimensions.
CREATE TABLE "knowledge_embeddings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "chunk_id" uuid NOT NULL,
  "content_hash" text NOT NULL,
  "provider" text NOT NULL,
  "model" text NOT NULL,
  "dimensions" integer NOT NULL,
  "projection_version" text NOT NULL,
  "embedding" vector(1536) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "knowledge_embeddings_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_embeddings_chunk_model_uq" UNIQUE ("workspace_id", "chunk_id", "model"),
  CONSTRAINT "knowledge_embeddings_chunk_fk" FOREIGN KEY ("workspace_id", "chunk_id")
    REFERENCES "knowledge_chunks"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_embeddings_dims_ck" CHECK ("dimensions" = 1536)
);
--> statement-breakpoint
CREATE INDEX "knowledge_embeddings_hash_idx" ON "knowledge_embeddings" ("workspace_id", "model", "content_hash");
--> statement-breakpoint

-- Expected chunk manifest per source generation; activation only flips a
-- complete generation, and only forward (a slow older job cannot win).
CREATE TABLE "knowledge_index_generations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "source_version_id" uuid NOT NULL,
  "generation" integer NOT NULL,
  "model" text NOT NULL,
  "expected_chunks" integer NOT NULL,
  "embedded_chunks" integer NOT NULL DEFAULT 0,
  "manifest_hash" text NOT NULL,
  "status" text NOT NULL DEFAULT 'building',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "ready_at" timestamptz,
  "activated_at" timestamptz,
  "last_error" text,
  CONSTRAINT "knowledge_index_generations_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_index_generations_uq" UNIQUE ("workspace_id", "source_id", "generation", "model"),
  CONSTRAINT "knowledge_index_generations_source_fk" FOREIGN KEY ("workspace_id", "source_id")
    REFERENCES "knowledge_sources"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "knowledge_index_generations_status_ck" CHECK ("status" IN ('building','ready','active','superseded','failed','revoked'))
);
--> statement-breakpoint

-- Durable knowledge work queue. Rows are written in the same transaction as the
-- change that needs them (transactional outbox); workers claim with SKIP
-- LOCKED leases, back off, checkpoint and dead-letter.
CREATE TABLE "knowledge_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "ref_id" uuid,
  "dedupe_key" text NOT NULL,
  "payload" jsonb NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "max_attempts" integer NOT NULL DEFAULT 6,
  "run_after" timestamptz NOT NULL DEFAULT now(),
  "lease_owner" text,
  "lease_until" timestamptz,
  "checkpoint" jsonb NOT NULL DEFAULT '{}',
  "last_error" text,
  "metrics" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "started_at" timestamptz,
  "finished_at" timestamptz,
  CONSTRAINT "knowledge_jobs_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "knowledge_jobs_dedupe_uq" UNIQUE ("workspace_id", "dedupe_key"),
  CONSTRAINT "knowledge_jobs_kind_ck" CHECK ("kind" IN ('parse_import','index_generation','reindex_workspace')),
  CONSTRAINT "knowledge_jobs_status_ck" CHECK ("status" IN ('queued','running','succeeded','failed','dead','cancelled'))
);
--> statement-breakpoint
CREATE INDEX "knowledge_jobs_claim_idx" ON "knowledge_jobs" ("status", "run_after") WHERE "status" IN ('queued','running');
--> statement-breakpoint

-- Row-level security: fail closed on every knowledge table.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'knowledge_sources','knowledge_source_versions','knowledge_uploads','knowledge_imports',
    'knowledge_import_regions','knowledge_staged_units','knowledge_import_columns','knowledge_mapping_templates',
    'knowledge_review_issues','knowledge_evidence','knowledge_entities','knowledge_facts',
    'knowledge_commercial_observations','knowledge_aliases','knowledge_publications','knowledge_chunks',
    'knowledge_embeddings','knowledge_index_generations','knowledge_jobs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO PUBLIC USING (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) WITH CHECK (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Grants only on the knowledge tables: the least-privilege grants 0002 set on
-- identity/audit tables must not be widened here.
DO $$
DECLARE
  app_role record;
  t text;
BEGIN
  SELECT rolsuper, rolbypassrls INTO app_role FROM pg_roles WHERE rolname = 'proxipilot_app';
  IF NOT FOUND THEN
    RAISE NOTICE 'proxipilot_app role not present; skipping knowledge grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'knowledge_sources','knowledge_source_versions','knowledge_uploads','knowledge_imports',
    'knowledge_import_regions','knowledge_staged_units','knowledge_import_columns',
    'knowledge_mapping_templates','knowledge_review_issues','knowledge_evidence',
    'knowledge_entities','knowledge_facts','knowledge_commercial_observations',
    'knowledge_aliases','knowledge_publications','knowledge_chunks',
    'knowledge_embeddings','knowledge_index_generations','knowledge_jobs'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO proxipilot_app', t);
  END LOOP;
END
$$;
