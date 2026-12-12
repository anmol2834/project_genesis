-- Foreign-key and garbage-collection indexes for knowledge tables so deleting
-- or superseding large sources reclaims evidence, chunks, vectors and staged
-- units in milliseconds without sequential scans on FK reference checks.
CREATE INDEX IF NOT EXISTS "knowledge_entities_evidence_idx"
  ON "knowledge_entities" ("workspace_id", "evidence_id")
  WHERE "evidence_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_facts_evidence_idx"
  ON "knowledge_facts" ("workspace_id", "evidence_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_commercial_observations_evidence_idx"
  ON "knowledge_commercial_observations" ("workspace_id", "evidence_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_aliases_evidence_idx"
  ON "knowledge_aliases" ("workspace_id", "evidence_id")
  WHERE "evidence_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_chunks_evidence_idx"
  ON "knowledge_chunks" ("workspace_id", "evidence_id")
  WHERE "evidence_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_evidence_staged_unit_idx"
  ON "knowledge_evidence" ("workspace_id", "staged_unit_id")
  WHERE "staged_unit_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_evidence_source_idx"
  ON "knowledge_evidence" ("workspace_id", "source_id");
