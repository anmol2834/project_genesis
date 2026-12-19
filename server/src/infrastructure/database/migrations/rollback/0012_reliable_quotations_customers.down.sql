-- Safe rollback for 0012_reliable_quotations_customers.sql
-- Removes additive Phase 5 & 6 columns and tables cleanly without touching 0000-0011 data.

DROP TABLE IF EXISTS "quote_linked_documents";
DROP TABLE IF EXISTS "quote_notes";

DROP INDEX IF EXISTS "quote_drafts_ws_lifecycle_idx";
ALTER TABLE "quote_draft_versions"
  DROP COLUMN IF EXISTS "issued_page_count",
  DROP COLUMN IF EXISTS "issued_size_bytes",
  DROP COLUMN IF EXISTS "issued_sha256",
  DROP COLUMN IF EXISTS "issued_object_key",
  DROP COLUMN IF EXISTS "issued_by",
  DROP COLUMN IF EXISTS "issued_at",
  DROP COLUMN IF EXISTS "lifecycle_state";

DROP INDEX IF EXISTS "quote_reviews_ws_customer_idx";
DROP INDEX IF EXISTS "quote_reviews_ws_display_num_uidx";
ALTER TABLE "quote_reviews"
  DROP COLUMN IF EXISTS "parent_review_id",
  DROP COLUMN IF EXISTS "lifecycle_state",
  DROP COLUMN IF EXISTS "freight_charge_json",
  DROP COLUMN IF EXISTS "customer_id",
  DROP COLUMN IF EXISTS "display_number";

DROP TABLE IF EXISTS "workspace_number_sequences";
DROP TABLE IF EXISTS "customers";
