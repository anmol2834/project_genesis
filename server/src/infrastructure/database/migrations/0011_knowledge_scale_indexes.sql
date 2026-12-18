-- Additive scale & hybrid-retrieval indexes validated by 100k-entity PG18 EXPLAIN benchmarks (§18).
-- All indexes are additive and safely reversible via rollback/0011_knowledge_scale_indexes.down.sql.

-- 1. Case-insensitive exact SKU / service-code lookup under workspace isolation
CREATE INDEX IF NOT EXISTS "knowledge_entities_ws_lower_key_idx"
  ON "knowledge_entities" ("workspace_id", lower("entity_key"))
  WHERE "status" = 'active';
--> statement-breakpoint

-- 2. Trigram title matching for typo-tolerant lexical & alias fallback
CREATE INDEX IF NOT EXISTS "knowledge_entities_title_trgm_idx"
  ON "knowledge_entities" USING gin ("title" gin_trgm_ops);
--> statement-breakpoint

-- 3. English full-text search index complementing the existing 'simple' FTS GIN index
CREATE INDEX IF NOT EXISTS "knowledge_chunks_fts_english_idx"
  ON "knowledge_chunks" USING gin (to_tsvector('english', "content"))
  WHERE "status" = 'active';
--> statement-breakpoint

-- 4. Active generation + projection composite lookup for version-consistent chunk joins
CREATE INDEX IF NOT EXISTS "knowledge_chunks_ws_source_gen_active_idx"
  ON "knowledge_chunks" ("workspace_id", "source_id", "generation", "projection")
  WHERE "status" = 'active';
--> statement-breakpoint

-- 5. Authoritative current-price / rate-range / min-max aggregate acceleration
CREATE INDEX IF NOT EXISTS "knowledge_obs_ws_current_price_idx"
  ON "knowledge_commercial_observations" ("workspace_id", "observation_kind", "currency", "amount")
  WHERE "is_current" = true AND "value_state" IN ('value', 'zero');
--> statement-breakpoint

-- 6. pgvector HNSW cosine distance index (used with single-vector ORDER BY + hnsw.iterative_scan)
CREATE INDEX IF NOT EXISTS "knowledge_embeddings_hnsw_cosine_idx"
  ON "knowledge_embeddings" USING hnsw ("embedding" vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
