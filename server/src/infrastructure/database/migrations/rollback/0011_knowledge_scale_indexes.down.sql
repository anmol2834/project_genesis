-- Reversible rollback for 0011_knowledge_scale_indexes.sql
DROP INDEX IF EXISTS "knowledge_embeddings_hnsw_cosine_idx";
DROP INDEX IF EXISTS "knowledge_obs_ws_current_price_idx";
DROP INDEX IF EXISTS "knowledge_chunks_ws_source_gen_active_idx";
DROP INDEX IF EXISTS "knowledge_chunks_fts_english_idx";
DROP INDEX IF EXISTS "knowledge_entities_title_trgm_idx";
DROP INDEX IF EXISTS "knowledge_entities_ws_lower_key_idx";
