-- Rollback for 0014_quote_cases_turn_artifacts_and_working_memory.sql
-- Safe only when reverting the schema in a disposable or pre-rollout database.
-- In production incidents, prefer disabling direct-draft/async flags rather than
-- dropping populated artifact ownership tables.

ALTER TABLE "quote_draft_versions"
  DROP CONSTRAINT IF EXISTS "quote_drafts_auth_method_ck",
  DROP COLUMN IF EXISTS "case_id",
  DROP COLUMN IF EXISTS "owner_turn_id",
  DROP COLUMN IF EXISTS "authorization_method";

ALTER TABLE "quote_confirmation_challenges"
  DROP CONSTRAINT IF EXISTS "quote_challenges_auth_method_ck",
  DROP COLUMN IF EXISTS "case_id",
  DROP COLUMN IF EXISTS "owner_turn_id",
  DROP COLUMN IF EXISTS "authorization_evidence_json",
  DROP COLUMN IF EXISTS "authorization_method";

ALTER TABLE "quote_reviews"
  DROP COLUMN IF EXISTS "case_id";

DROP INDEX IF EXISTS "retrieval_sessions_expires_sweep_idx";
DROP INDEX IF EXISTS "conv_wf_actions_expiry_idx";
DROP INDEX IF EXISTS "conv_wf_actions_turn_page_idx";

ALTER TABLE "conversation_workflow_actions"
  DROP COLUMN IF EXISTS "expires_at",
  DROP COLUMN IF EXISTS "case_id";

ALTER TABLE "conversation_threads"
  DROP COLUMN IF EXISTS "memory_expires_at",
  DROP COLUMN IF EXISTS "focused_case_id";

DROP TABLE IF EXISTS "conversation_continuation_jobs";
DROP TABLE IF EXISTS "conversation_working_facts";
DROP TABLE IF EXISTS "conversation_turn_artifacts";
DROP TABLE IF EXISTS "conversation_cases";
