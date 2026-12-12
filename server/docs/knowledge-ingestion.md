# Knowledge ingestion: upload → review → publish → search-ready

This page is the operator runbook and the API contract for the six Knowledge Center
categories (`company-info`, `products-services`, `policies-sla`, `coupons-offers`,
`faqs-playbooks`, `brand-collateral`). The client side is `client/lib/knowledge/api-adapter.ts`.

## 1. How it fits together

```
browser ──grant──▶ API ──PUT bytes──▶ private object storage (S3; filesystem in dev/tests)
        ──finalize─▶ API: re-reads + hashes the object, creates source / immutable version /
                      import + a parse_import job in ONE transaction (outbox)
worker  ──parse_import──▶ inventory (sheets, regions, ordered cells / passages) → staging tables
                          → column proposals → validation issues → import `needs_review` | `ready`
member  ──review──▶ column decisions, currency, sheet category, issue resolutions (revisioned)
owner/admin ──publish──▶ ONE transaction: evidence, entities, facts, commercial observations,
                          aliases, publication row, chunk manifest for generation g, index job
worker  ──index_generation──▶ embed batches outside transactions; write each batch under an
                          eligibility recheck; activate g only if the stored chunk set equals the
                          manifest AND active_generation < g AND the source is not deleted
```

Uploaded, published and search-ready are separate facts (`GET …/overview` → `counts`).
Structured answers (price, stock, capacity, rates, variants) read published facts and
observations directly, so they are correct the moment publication commits. Similarity search
reads only chunks of the source's **active** generation, so it never sees half an index.

### Tenant isolation (defence in depth)

1. Every route is `RequireWorkspace(<capability>)`; the workspace id comes from the verified
   membership, never from the body.
2. Every query filters `workspace_id` explicitly.
3. Every foreign key is composite `(workspace_id, id)`: a row of tenant B cannot reference a
   row of tenant A (the test suite proves the insert fails).
4. RLS is `ENABLE` + `FORCE` on all 19 knowledge tables. The API must connect as
   `proxipilot_app` (`NOSUPERUSER NOBYPASSRLS`, owns no table). The suite runs the whole API
   under that role.
5. Entity keys, aliases, templates, embeddings reuse and idempotency keys are unique **per
   workspace**: the same SKU in two businesses is two unrelated rows.

### Capabilities

| Capability | Roles | Allows |
| --- | --- | --- |
| `knowledge.read` | owner, admin, member | overview, sources, records + evidence, import review, retrieval checks |
| `knowledge.import` | owner, admin, member | upload, manual entries (members' entries stay drafts), review edits, pin |
| `knowledge.publish` | owner, admin | publish, delete source, reindex, replay jobs |

## 2. API (all under `/api/v1/workspaces/:workspaceId/knowledge`)

Mutations need the session cookie and `x-csrf-token`. Review mutations carry
`expectedRevision`; a concurrent change returns `409 version_conflict`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `upload-limits` | `{ maxBytes, maxRowsPerFile, maxDocumentPages, acceptedFormats, storageConfigured }` (shown before transfer) |
| POST | `uploads` | grant: `{ categorySlug, fileName, sizeBytes, sha256?, visibility, idempotencyKey, sourceId?, tags? }` → `{ uploadId, uploadPath, contentType, maxBytes, expiresAt }`; 413 over the limit |
| PUT | `uploads/:id/content` | raw bytes, `application/octet-stream`; size, sha256 and file signature checked; only the grantee |
| POST | `uploads/:id/finalize` | → `{ sourceId, sourceVersionId, importId }` (idempotent) |
| POST | `manual-entries` | `kind: service | product | record` + `idempotencyKey`; owners/admins publish immediately, members create a draft |
| GET | `imports/:id` | review view (columns, samples, issues, row outcomes, revision, index state) |
| PATCH | `imports/:id/columns/:columnId` | `{ expectedRevision, targetField (may be field@basis), skipReason?, customFieldSpec?, reservationsDeducted? }` |
| PATCH | `imports/:id/currency` / `sheets/:sheetId` / `publish-mode` | revisioned |
| POST | `imports/:id/issues/:issueId/resolve` | revisioned |
| POST | `imports/:id/publish` | `{ expectedRevision, publishValidOnly?, idempotencyKey? }` (`knowledge.publish`) |
| GET | `overview`, `sources`, `sources/:id` | |
| GET | `index-status` | `{ model, generations[], jobs[] (counts by kind/status), attention[] }`; `attention` lists failed/dead jobs with `jobId` (for replay), source, attempts and a 300-character error summary |
| POST | `sources/:id/pin` | |
| DELETE | `sources/:id` | revokes on the read path immediately |
| POST | `reindex` | `{ repair, sourceId?, force? }` → per-source report |
| POST | `jobs/:jobId/replay` | failed / dead / cancelled job back to the queue |
| GET | `retrieval/services-by-rate`, `price`, `variants`, `availability`, `continuous-airborne`, `search` | verification endpoints; `projection=buyer` (default) never includes `internal_only` data |

## 3. Migration order and configuration

Migrations apply in journal order: `0000_foundation` → `0001_rls_and_search` →
`0002_identity_authz` → `0003_workspace_business_type` → **`0004_knowledge_ingestion`**.

`0004` is additive (19 new tables, indexes, RLS policies, grants to `proxipilot_app` on the
knowledge tables only). It needs the `vector` and `pg_trgm` extensions (created if missing).

```powershell
# take a Neon branch / snapshot first
npm run build
npm run db:migrate          # uses MIGRATION_DATABASE_URL
```

Rollback: drop the 19 `knowledge_*` tables (nothing else references them) and deploy the
previous build. Originals in object storage are not deleted by a rollback.

| Variable | Default | Meaning |
| --- | --- | --- |
| `STORAGE_DRIVER` | `s3` | `filesystem` only for local dev and tests |
| `STORAGE_FILESYSTEM_ROOT` | – | private folder for the filesystem driver |
| `S3_BUCKET`, `S3_REGION`, … | – | private bucket for originals (`workspaces/<ws>/knowledge/uploads/<id>/original.<ext>`) |
| `UPLOAD_MAX_BYTES` | 10 MiB | per-file limit, returned by `upload-limits` |
| `AI_PROVIDER`, `OPENAI_EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | `mock`, –, `1536` | `openai` + `text-embedding-3-small` + `1536` in deployed environments |
| `KNOWLEDGE_WORKER_IN_API` | `false` | run the job loop inside the API (local dev only) |
| `KNOWLEDGE_WORKER_CONCURRENCY` | `2` | jobs per worker process |
| `KNOWLEDGE_EMBED_BATCH_SIZE` | `64` | chunks per provider call |
| `KNOWLEDGE_EMBED_TIMEOUT_MS` | `30000` | provider call timeout (no SDK retries; the job retries) |
| `KNOWLEDGE_MAX_ROWS_PER_FILE` | `50000` | parse limit |
| `KNOWLEDGE_MAX_DOCUMENT_PAGES` | `400` | parse limit |

The worker is `npm run worker:prod` (`worker:dev` locally). It polls `knowledge_jobs`
(`FOR UPDATE SKIP LOCKED`, 300 s lease, refreshed every 60 s while embedding).

## 4. Runbook

All queries below run as the migration/owner role, always with a workspace filter.

### Diagnose a stuck import

```sql
-- 1. where is it?
SELECT id, status, stage, processing_pct, error_code, error_message, revision, updated_at
FROM knowledge_imports WHERE workspace_id = $ws AND id = $import;

-- 2. its jobs (parse_import refs the import; index_generation refs the source)
SELECT id, kind, status, attempts, max_attempts, run_after, lease_until, last_error, metrics, checkpoint
FROM knowledge_jobs WHERE workspace_id = $ws
  AND (ref_id = $import OR ref_id = (SELECT source_id FROM knowledge_imports WHERE id = $import))
ORDER BY created_at;
```

| Symptom | Meaning | Action |
| --- | --- | --- |
| import `queued`, job `queued`, `run_after` in the past | no worker is running | start the worker |
| job `queued`, `run_after` in the future, `last_error` set | transient failure, backing off (5 s · 2^(n-1), max 15 min) | wait, or fix the cause |
| job `running`, `lease_until` in the past | worker died; the next claim takes it over | none |
| job `dead` | 6 attempts failed (e.g. provider outage) | fix the cause, then **replay** |
| job `failed` | permanent error (bad file, checksum mismatch, no handler) | read `last_error`; usually the user re-uploads |
| import `needs_review` | blocking issues remain | resolve in the review screen |
| published, `indexState` `indexing` for long | see the generation below | check the index job |

`metrics.phases` on a parse job (and the `Knowledge import published` log line) break the time
down by phase (`readObjectMs`, `inventoryMs`, `stageMs`, `validateMs`, `revalidateMs`,
`draftsMs`, `coreMs`, `finalizeMs`).

### Replay a failed job

`POST …/knowledge/jobs/:jobId/replay` (owner/admin). It resets the attempt budget and queues
the job. Replays are safe: a parse job for an import that is no longer `queued/processing` is
a no-op; an index job for a generation that is already active, superseded or revoked is
retired without changes; embeddings are `ON CONFLICT DO NOTHING`.

### Reindex

```http
POST …/knowledge/reindex   { "repair": false }                     # report only
POST …/knowledge/reindex   { "repair": true, "sourceId": "…" }     # rebuild one source
POST …/knowledge/reindex   { "repair": true, "force": true }       # rebuild everything (model change)
```

The report lists, per published source: `missingVectors`, `inactiveReferences`,
`failedGenerations`, `pendingJobs`, `staleManifest`. A repair writes a **new** generation;
the current one keeps serving until the new one activates. Embeddings are reused by content
hash within the workspace and model, so a rebuild only pays for changed text. Changing
`OPENAI_EMBEDDING_MODEL` makes every manifest stale: run a forced reindex.

### Recover a publication

* **Wrong data published:** upload the corrected file as a new version of the same source
  (`sourceId` on the grant), review, publish. Facts are superseded (history kept), and the
  new generation replaces the old one when it is complete.
* **Delete a source:** `DELETE …/sources/:id`. Chunks are revoked, entities archived and jobs
  cancelled in the same transaction; an in-flight embedding batch rechecks eligibility and
  stops; the generation never activates.
* **Index lost or inconsistent** (restored database, manual deletes): `reindex` with
  `repair: true`.
* **Publication interrupted:** publication is one transaction; it either committed (the
  import is `published`) or nothing changed. Publish again with the same revision; the same
  `idempotencyKey` returns the original result.

## 5. Release gates and metrics

Gates (enforced in code and covered by `npm run test:knowledge`):

1. Activation only when the stored chunk set equals the manifest (`count` + `manifest_hash`).
2. Activation only forward (`active_generation < g`) and never on a deleted source.
3. A stale draft cannot publish over a newer published version (`version_superseded`).
4. Critical fields (money, stock, capacity, duration, billing basis) never publish from a
   fuzzy guess: exact alias, approved template or a reviewer decision only.
5. Buyer projection excludes `internal_only` sources, records and fields.
6. Same text, same model, same workspace → vector reused; vectors never cross workspaces.

Metrics to watch (job `metrics` / logs): parse `phases.*`, `rows`; index `embedded`,
`reused`, `batches`, `promptTokens`, `durationMs`, `queueLagMs` (database clock);
`index-status` → `lagSeconds` per generation; counts of `dead` jobs (alert > 0) and of
generations `building` for more than 15 minutes.

## 6. Tests

```powershell
# Isolated database (name must end in _test) and the runtime role:
#   CREATE DATABASE proxipilot_knowledge_test;
#   CREATE ROLE proxipilot_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
#   GRANT proxipilot_app TO <owner role> WITH SET TRUE, INHERIT FALSE;
$env:KNOWLEDGE_MIGRATION_DATABASE_URL = "<owner URL to …/proxipilot_knowledge_test (direct endpoint)>"
$env:KNOWLEDGE_DATABASE_URL = "<same URL>&options=-c%20role%3Dproxipilot_app"
npm run test:knowledge
```

The suite migrates the test database, truncates it, runs the real API in-process (real
sessions via the controlled OIDC issuer, CSRF, RBAC), uses the filesystem storage driver in a
temp folder and deterministic mock embeddings. `options=-c role=…` needs the direct (not
pooled) Neon endpoint.
