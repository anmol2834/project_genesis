-- Reversible rollback for 0007_sales_quote_workflow.sql
-- Safely drops only objects introduced in 0007 without touching prior tables or user data.
-- Never re-enables any unverified quotation generation path.

DROP TABLE IF EXISTS "quote_approvals";
DROP TABLE IF EXISTS "quote_draft_versions";
DROP TABLE IF EXISTS "quote_confirmation_challenges";
DROP TABLE IF EXISTS "quote_review_lines";
DROP TABLE IF EXISTS "quote_reviews";
DROP TABLE IF EXISTS "workspace_tax_settings";
DROP TABLE IF EXISTS "stock_current_projections";
DROP TABLE IF EXISTS "stock_verification_observations";
DROP TABLE IF EXISTS "rfq_job_attachments";
DROP TABLE IF EXISTS "retrieval_page_idempotency";
DROP TABLE IF EXISTS "retrieval_result_sessions";
DROP TABLE IF EXISTS "conversation_decisions";
DROP TABLE IF EXISTS "conversation_idempotency_keys";

ALTER TABLE "rfq_lines"
  DROP COLUMN IF EXISTS "source_coordinates",
  DROP COLUMN IF EXISTS "attachment_id";

ALTER TABLE "conversation_threads"
  DROP COLUMN IF EXISTS "summary_through_ordinal",
  DROP COLUMN IF EXISTS "summary_revision",
  DROP COLUMN IF EXISTS "summary_json";
