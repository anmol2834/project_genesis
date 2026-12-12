-- Additive schema for retrieval, capability dictionary, typed measures,
-- chunk-to-evidence provenance, durable workspace conversations, resumable
-- RFQs, channel event deduplication, and redacted retrieval telemetry.
--
-- Backward compatibility:
--   - Preserves all 19 existing knowledge_* tables, IDs, facts, evidence,
--     chunks, embeddings and active generations.
--   - Extends knowledge_jobs.kind check constraint additively to support
--     'enrich_capabilities' and 'process_rfq'.
--   - Every new table carries workspace_id, composite (workspace_id, id) FKs,
--     ENABLE/FORCE ROW LEVEL SECURITY, and least-privilege grants to
--     proxipilot_app (NOSUPERUSER NOBYPASSRLS).

ALTER TABLE "knowledge_jobs" DROP CONSTRAINT IF EXISTS "knowledge_jobs_kind_ck";
--> statement-breakpoint
ALTER TABLE "knowledge_jobs" ADD CONSTRAINT "knowledge_jobs_kind_ck"
  CHECK ("kind" IN ('parse_import','index_generation','reindex_workspace','enrich_capabilities','process_rfq'));
--> statement-breakpoint

/* ==========================================================================
 * 1. CAPABILITY DICTIONARY, ENTITY CAPABILITIES, MEASURES & CHUNK EVIDENCE
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "capability_concepts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "concept_key" text NOT NULL,
  "label" text NOT NULL,
  "task" text NOT NULL DEFAULT '',
  "object_noun" text NOT NULL DEFAULT '',
  "definition" text NOT NULL DEFAULT '',
  "language" text NOT NULL DEFAULT 'en',
  "phrases" text[] NOT NULL DEFAULT '{}',
  "exclusions" text[] NOT NULL DEFAULT '{}',
  "parent_concept_id" uuid,
  "review_state" text NOT NULL DEFAULT 'proposed',
  "version" integer NOT NULL DEFAULT 1,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "capability_concepts_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "capability_concepts_ws_key_uq" UNIQUE ("workspace_id", "concept_key"),
  CONSTRAINT "capability_concepts_parent_fk" FOREIGN KEY ("workspace_id", "parent_concept_id")
    REFERENCES "capability_concepts"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "capability_concepts_review_ck" CHECK ("review_state" IN ('proposed','approved','rejected','deprecated'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capability_concepts_ws_review_idx"
  ON "capability_concepts" ("workspace_id", "review_state", "concept_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capability_concepts_label_trgm_idx"
  ON "capability_concepts" USING gin ("label" gin_trgm_ops);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "entity_capabilities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "entity_id" uuid NOT NULL,
  "concept_id" uuid NOT NULL,
  "role" text NOT NULL DEFAULT 'complete_offering',
  "polarity" text NOT NULL DEFAULT 'supports',
  "conditions" jsonb NOT NULL DEFAULT '{}',
  "effective_from" timestamptz,
  "effective_to" timestamptz,
  "source_version_id" uuid NOT NULL,
  "evidence_id" uuid NOT NULL,
  "review_state" text NOT NULL DEFAULT 'proposed',
  "origin" text NOT NULL DEFAULT 'rule',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "entity_capabilities_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "entity_capabilities_uq" UNIQUE ("workspace_id", "entity_id", "concept_id", "role", "polarity"),
  CONSTRAINT "entity_capabilities_entity_fk" FOREIGN KEY ("workspace_id", "entity_id")
    REFERENCES "knowledge_entities"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "entity_capabilities_concept_fk" FOREIGN KEY ("workspace_id", "concept_id")
    REFERENCES "capability_concepts"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "entity_capabilities_version_fk" FOREIGN KEY ("workspace_id", "source_version_id")
    REFERENCES "knowledge_source_versions"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "entity_capabilities_evidence_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "entity_capabilities_role_ck" CHECK ("role" IN (
    'complete_offering','complete_equipment','accessory','spare_part','installation_service','subscription','support_process','component'
  )),
  CONSTRAINT "entity_capabilities_polarity_ck" CHECK ("polarity" IN ('supports','excludes','requires','conditional')),
  CONSTRAINT "entity_capabilities_review_ck" CHECK ("review_state" IN ('proposed','approved','rejected'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_capabilities_concept_idx"
  ON "entity_capabilities" ("workspace_id", "concept_id", "review_state", "polarity");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_capabilities_entity_idx"
  ON "entity_capabilities" ("workspace_id", "entity_id", "review_state");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_capabilities_evidence_idx"
  ON "entity_capabilities" ("workspace_id", "evidence_id");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "measure_definitions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "measure_key" text NOT NULL,
  "label" text NOT NULL,
  "subject_role" text NOT NULL DEFAULT 'offering',
  "dimension" text NOT NULL,
  "canonical_unit" text NOT NULL,
  "allowed_operators" text[] NOT NULL DEFAULT ARRAY['>=','<=','=','between'],
  "unit_conversions" jsonb NOT NULL DEFAULT '{}',
  "qualifier_policy" text NOT NULL DEFAULT 'strict_guarantee',
  "field_aliases" text[] NOT NULL DEFAULT '{}',
  "excluded_field_aliases" text[] NOT NULL DEFAULT '{}',
  "conditions_schema" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "measure_definitions_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "measure_definitions_ws_key_uq" UNIQUE ("workspace_id", "measure_key")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "chunk_evidence" (
  "workspace_id" uuid NOT NULL,
  "chunk_id" uuid NOT NULL,
  "fact_id" uuid,
  "evidence_id" uuid NOT NULL,
  "field_key" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chunk_evidence_pk" UNIQUE ("workspace_id", "chunk_id", "evidence_id", "field_key"),
  CONSTRAINT "chunk_evidence_chunk_fk" FOREIGN KEY ("workspace_id", "chunk_id")
    REFERENCES "knowledge_chunks"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "chunk_evidence_fact_fk" FOREIGN KEY ("workspace_id", "fact_id")
    REFERENCES "knowledge_facts"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "chunk_evidence_ev_fk" FOREIGN KEY ("workspace_id", "evidence_id")
    REFERENCES "knowledge_evidence"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chunk_evidence_chunk_idx" ON "chunk_evidence" ("workspace_id", "chunk_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chunk_evidence_evidence_idx" ON "chunk_evidence" ("workspace_id", "evidence_id");
--> statement-breakpoint

/* ==========================================================================
 * 2. DURABLE WORKSPACE CONVERSATIONS, MEMORY, ATTACHMENTS & RESUMABLE EVENTS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "conversation_threads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "title" text NOT NULL DEFAULT 'New conversation',
  "channel" text NOT NULL DEFAULT 'workspace_chat',
  "external_account_id" text,
  "external_thread_ref" text,
  "default_audience" text NOT NULL DEFAULT 'buyer',
  "active_revision" integer NOT NULL DEFAULT 1,
  "memory_state" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "archived_at" timestamptz,
  CONSTRAINT "conversation_threads_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conversation_threads_channel_ck" CHECK ("channel" IN ('workspace_chat','whatsapp','email')),
  CONSTRAINT "conversation_threads_audience_ck" CHECK ("default_audience" IN ('buyer','internal'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_threads_ws_updated_idx"
  ON "conversation_threads" ("workspace_id", "updated_at" DESC) WHERE "archived_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversation_threads_ext_uidx"
  ON "conversation_threads" ("workspace_id", "channel", "external_account_id", "external_thread_ref")
  WHERE "external_account_id" IS NOT NULL AND "external_thread_ref" IS NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "conversation_attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid,
  "uploaded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "file_name" text NOT NULL,
  "format" text NOT NULL,
  "content_type" text NOT NULL DEFAULT 'application/octet-stream',
  "object_key" text NOT NULL,
  "declared_size" bigint NOT NULL,
  "received_size" bigint,
  "declared_sha256" text,
  "received_sha256" text,
  "status" text NOT NULL DEFAULT 'granted',
  "parsed_manifest" jsonb,
  "error_code" text,
  "error_message" text,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conversation_attachments_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conversation_attachments_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "conversation_attachments_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conversation_attachments_status_ck" CHECK ("status" IN ('granted','received','ready','failed','expired'))
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "conversation_turns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "thread_id" uuid NOT NULL,
  "parent_turn_id" uuid,
  "turn_ordinal" integer NOT NULL,
  "request_id" text NOT NULL,
  "request_hash" text NOT NULL,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "channel" text NOT NULL DEFAULT 'workspace_chat',
  "external_event_id" text,
  "requested_audience" text NOT NULL DEFAULT 'buyer',
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "message_text" text NOT NULL,
  "attachment_ids" uuid[] NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'queued',
  "revision" integer NOT NULL DEFAULT 1,
  "answer_text" text,
  "answer_language" text NOT NULL DEFAULT 'en',
  "displayed_entity_ids" uuid[] NOT NULL DEFAULT '{}',
  "result_payload" jsonb,
  "error_code" text,
  "error_message" text,
  "cancelled_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz,
  CONSTRAINT "conversation_turns_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conversation_turns_req_uq" UNIQUE ("workspace_id", "thread_id", "request_id"),
  CONSTRAINT "conversation_turns_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "conversation_turns_parent_fk" FOREIGN KEY ("workspace_id", "parent_turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "conversation_turns_status_ck" CHECK ("status" IN ('queued','running','completed','partial','failed','cancelled')),
  CONSTRAINT "conversation_turns_audience_ck" CHECK (
    "requested_audience" IN ('buyer','internal') AND "effective_audience" IN ('buyer','internal')
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_turns_thread_ord_idx"
  ON "conversation_turns" ("workspace_id", "thread_id", "turn_ordinal" ASC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "conversation_turn_requirements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "turn_id" uuid NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "requirement_id" text NOT NULL,
  "ordinal" integer NOT NULL,
  "original_spans" jsonb NOT NULL DEFAULT '[]',
  "intent" text NOT NULL,
  "query_mode" text NOT NULL DEFAULT 'discovery',
  "requested_fields" text[] NOT NULL DEFAULT '{}',
  "entity_refs" jsonb NOT NULL DEFAULT '[]',
  "hard_predicates" jsonb NOT NULL DEFAULT '[]',
  "preferences" jsonb NOT NULL DEFAULT '[]',
  "alternatives" jsonb NOT NULL DEFAULT '[]',
  "exclusions" jsonb NOT NULL DEFAULT '[]',
  "dependencies" text[] NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'pending',
  "route_outcomes" jsonb NOT NULL DEFAULT '[]',
  "claims" jsonb NOT NULL DEFAULT '[]',
  "gaps" jsonb NOT NULL DEFAULT '[]',
  "coverage" jsonb NOT NULL DEFAULT '{}',
  "clarification" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conversation_turn_req_uq" UNIQUE ("workspace_id", "turn_id", "revision", "requirement_id"),
  CONSTRAINT "conversation_turn_req_turn_fk" FOREIGN KEY ("workspace_id", "turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "conversation_turn_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "turn_id" uuid NOT NULL,
  "seq" integer NOT NULL,
  "event_type" text NOT NULL,
  "label" text NOT NULL,
  "payload" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "conversation_turn_events_seq_uq" UNIQUE ("workspace_id", "turn_id", "seq"),
  CONSTRAINT "conversation_turn_events_turn_fk" FOREIGN KEY ("workspace_id", "turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint

/* ==========================================================================
 * 3. DURABLE RESUMABLE RFQ BATCH EXECUTION & EXHAUSTIVE LEDGER
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "rfq_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "thread_id" uuid,
  "turn_id" uuid,
  "attachment_id" uuid,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "status" text NOT NULL DEFAULT 'queued',
  "catalogue_revision" text NOT NULL DEFAULT '0',
  "total_regions" integer NOT NULL DEFAULT 0,
  "total_lines" integer NOT NULL DEFAULT 0,
  "processed_lines" integer NOT NULL DEFAULT 0,
  "verified_count" integer NOT NULL DEFAULT 0,
  "clarification_count" integer NOT NULL DEFAULT 0,
  "unmatched_count" integer NOT NULL DEFAULT 0,
  "failed_count" integer NOT NULL DEFAULT 0,
  "manifest" jsonb NOT NULL DEFAULT '{}',
  "checkpoint" jsonb NOT NULL DEFAULT '{}',
  "summary_text" text,
  "error_message" text,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "cancelled_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz,
  CONSTRAINT "rfq_jobs_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "rfq_jobs_idem_uq" UNIQUE ("workspace_id", "idempotency_key"),
  CONSTRAINT "rfq_jobs_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "rfq_jobs_turn_fk" FOREIGN KEY ("workspace_id", "turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "rfq_jobs_att_fk" FOREIGN KEY ("workspace_id", "attachment_id")
    REFERENCES "conversation_attachments"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "rfq_jobs_status_ck" CHECK ("status" IN ('queued','running','completed','partial','failed','cancelled')),
  CONSTRAINT "rfq_jobs_audience_ck" CHECK ("effective_audience" IN ('buyer','internal'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_jobs_ws_created_idx"
  ON "rfq_jobs" ("workspace_id", "created_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "rfq_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "rfq_job_id" uuid NOT NULL,
  "line_ordinal" integer NOT NULL,
  "line_key" text NOT NULL,
  "sheet_name" text,
  "page_number" integer,
  "row_ordinal" integer,
  "raw_text" text NOT NULL,
  "extracted_code" text,
  "extracted_description" text NOT NULL,
  "quantity" text,
  "unit" text,
  "requested_tier" text,
  "shared_heading" text,
  "conditions" jsonb NOT NULL DEFAULT '{}',
  "is_duplicate" boolean NOT NULL DEFAULT false,
  "group_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "rfq_lines_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "rfq_lines_job_ord_uq" UNIQUE ("workspace_id", "rfq_job_id", "line_ordinal"),
  CONSTRAINT "rfq_lines_job_fk" FOREIGN KEY ("workspace_id", "rfq_job_id")
    REFERENCES "rfq_jobs"("workspace_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_lines_job_group_idx"
  ON "rfq_lines" ("workspace_id", "rfq_job_id", "group_key");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "rfq_line_results" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL,
  "rfq_job_id" uuid NOT NULL,
  "rfq_line_id" uuid NOT NULL,
  "requirement_key" text NOT NULL DEFAULT 'primary',
  "revision" integer NOT NULL DEFAULT 1,
  "status" text NOT NULL DEFAULT 'pending',
  "route_used" text,
  "candidate_entity_id" uuid,
  "candidate_code" text,
  "candidate_title" text,
  "candidates" jsonb NOT NULL DEFAULT '[]',
  "commercial_summary" jsonb NOT NULL DEFAULT '{}',
  "verdict" text NOT NULL DEFAULT 'pending',
  "missing_data" text[] NOT NULL DEFAULT '{}',
  "next_action" text,
  "evidence_refs" jsonb NOT NULL DEFAULT '[]',
  "error_code" text,
  "error_message" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "rfq_line_results_uq" UNIQUE ("workspace_id", "rfq_job_id", "rfq_line_id", "requirement_key", "revision"),
  CONSTRAINT "rfq_line_results_job_fk" FOREIGN KEY ("workspace_id", "rfq_job_id")
    REFERENCES "rfq_jobs"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "rfq_line_results_line_fk" FOREIGN KEY ("workspace_id", "rfq_line_id")
    REFERENCES "rfq_lines"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "rfq_line_results_status_ck" CHECK ("status" IN (
    'pending','verified','clarification_needed','no_verified_match','failed'
  ))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_line_results_job_status_idx"
  ON "rfq_line_results" ("workspace_id", "rfq_job_id", "status");
--> statement-breakpoint

/* ==========================================================================
 * 4. CHANNEL DEDUPLICATION & REDACTED RETRIEVAL OBSERVABILITY
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "channel_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "channel" text NOT NULL,
  "account_id" text NOT NULL,
  "external_event_id" text NOT NULL,
  "external_thread_ref" text,
  "sender_binding_id" text,
  "event_timestamp" timestamptz,
  "payload_hash" text NOT NULL,
  "thread_id" uuid,
  "turn_id" uuid,
  "status" text NOT NULL DEFAULT 'accepted',
  "received_at" timestamptz NOT NULL DEFAULT now(),
  "processed_at" timestamptz,
  CONSTRAINT "channel_events_dedupe_uq" UNIQUE ("workspace_id", "channel", "account_id", "external_event_id"),
  CONSTRAINT "channel_events_thread_fk" FOREIGN KEY ("workspace_id", "thread_id")
    REFERENCES "conversation_threads"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "channel_events_turn_fk" FOREIGN KEY ("workspace_id", "turn_id")
    REFERENCES "conversation_turns"("workspace_id", "id") ON DELETE SET NULL,
  CONSTRAINT "channel_events_channel_ck" CHECK ("channel" IN ('whatsapp','email'))
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "retrieval_traces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "request_id" text NOT NULL,
  "turn_id" uuid,
  "requirement_id" text,
  "channel" text NOT NULL DEFAULT 'workspace_chat',
  "effective_audience" text NOT NULL DEFAULT 'buyer',
  "routes_json" jsonb NOT NULL DEFAULT '[]',
  "source_versions" jsonb NOT NULL DEFAULT '[]',
  "candidate_counts" jsonb NOT NULL DEFAULT '{}',
  "recovery_reason" text,
  "latency_ms" integer NOT NULL DEFAULT 0,
  "token_usage" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retrieval_traces_ws_created_idx"
  ON "retrieval_traces" ("workspace_id", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 5. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'capability_concepts','entity_capabilities','measure_definitions','chunk_evidence',
    'conversation_threads','conversation_attachments','conversation_turns',
    'conversation_turn_requirements','conversation_turn_events',
    'rfq_jobs','rfq_lines','rfq_line_results',
    'channel_events','retrieval_traces'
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
    RAISE NOTICE 'proxipilot_app role not present; skipping rag/chat/rfq grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'capability_concepts','entity_capabilities','measure_definitions','chunk_evidence',
    'conversation_threads','conversation_attachments','conversation_turns',
    'conversation_turn_requirements','conversation_turn_events',
    'rfq_jobs','rfq_lines','rfq_line_results',
    'channel_events','retrieval_traces'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO proxipilot_app', t);
  END LOOP;
END
$$;
