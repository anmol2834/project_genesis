-- Non-destructive rollback for 0008_quotation_workflow_and_templates.sql.
-- Drops only the additive objects introduced in 0008; preserves all pre-0008 tables and rows.

DROP INDEX IF EXISTS "quote_drafts_pdf_status_idx";
ALTER TABLE "quote_draft_versions"
  DROP COLUMN IF EXISTS "pdf_cache_key",
  DROP COLUMN IF EXISTS "pdf_rendered_at",
  DROP COLUMN IF EXISTS "pdf_attempts",
  DROP COLUMN IF EXISTS "pdf_error",
  DROP COLUMN IF EXISTS "pdf_render_ms",
  DROP COLUMN IF EXISTS "pdf_page_count",
  DROP COLUMN IF EXISTS "pdf_size_bytes",
  DROP COLUMN IF EXISTS "pdf_sha256",
  DROP COLUMN IF EXISTS "pdf_status",
  DROP COLUMN IF EXISTS "locale",
  DROP COLUMN IF EXISTS "logo_asset_hash",
  DROP COLUMN IF EXISTS "template_version",
  DROP COLUMN IF EXISTS "template_id";

ALTER TABLE "quote_review_lines"
  DROP COLUMN IF EXISTS "unit_conflict_reason",
  DROP COLUMN IF EXISTS "shortfall_resolution",
  DROP COLUMN IF EXISTS "stock_verified_at",
  DROP COLUMN IF EXISTS "stock_is_stale",
  DROP COLUMN IF EXISTS "stock_basis",
  DROP COLUMN IF EXISTS "site_name",
  DROP COLUMN IF EXISTS "location";

ALTER TABLE "quote_reviews"
  DROP COLUMN IF EXISTS "locale",
  DROP COLUMN IF EXISTS "seller_overrides_json",
  DROP COLUMN IF EXISTS "buyer_details_json",
  DROP COLUMN IF EXISTS "seller_logo_skipped",
  DROP COLUMN IF EXISTS "seller_logo_asset_id",
  DROP COLUMN IF EXISTS "template_selection_mode",
  DROP COLUMN IF EXISTS "template_selection_reason",
  DROP COLUMN IF EXISTS "template_version",
  DROP COLUMN IF EXISTS "template_id";

DROP TABLE IF EXISTS "workspace_brand_assets";
DROP TABLE IF EXISTS "conversation_workflow_actions";
