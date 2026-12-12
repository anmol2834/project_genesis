# Knowledge ingestion: implementation report

The runbook and API contract are in `knowledge-ingestion.md`. This report covers what was built, one request traced end to end, and what was verified where.

## 1. What changed

| Area | Files |
| --- | --- |
| Schema | `migrations/0004_knowledge_ingestion.sql`: 19 tables, composite tenant FKs, RLS `ENABLE` + `FORCE`, grants scoped to these tables. Fails if `proxipilot_app` is superuser or BYPASSRLS. |
| Domain | `modules/knowledge/domain/*`: categories, field schema, loss-aware mapping, value parsing (money ranges, billing basis, durations, stock, zero vs blank), buyer projection, Devanagari → Hinglish query variants |
| Parsing | `modules/knowledge/parsing/*`: CSV/XLSX/PDF/DOCX/text inventory, ordered cells and passages |
| Services | upload (grant → PUT → finalize, outbox), staging (parse job), publication (one transaction), index (generations, batched embeddings, conditional activation), jobs (lease, backoff, dead-letter, replay), read, retrieval |
| API | 26 routes under `/api/v1/workspaces/:workspaceId/knowledge`, each behind `RequireWorkspace(knowledge.read / import / publish)` |
| Worker | `npm run worker:prod`; optional in-API loop for local dev |
| Client | `client/lib/knowledge/api-adapter.ts` replaces the browser-memory adapter in `KnowledgeProvider`. The upload limit is fetched before transfer. Review and publish are gated by capability. Polling runs while processing or indexing. |
| Tests | `test/knowledge.knowledge-spec.ts` (21 integration tests), `test/knowledge-semantic.semantic-spec.ts` (real model, opt-in), `domain/values.spec.ts` (unit) |
| Docs | `docs/knowledge-ingestion.md`, `README.md` (migration 0004), `.env.example`, `client/docs/knowledge-api-contract.md` |

## 2. End-to-end trace: a member uploads a price list, an admin publishes, a buyer asks "M-42 ka price kya hai?"

1. **Limit before transfer.** `GET …/knowledge/upload-limits` → `{ maxBytes, maxRowsPerFile, maxDocumentPages, acceptedFormats }`. The upload view rejects an oversized file locally. The server enforces the limit again at the grant: a declared size over the limit returns 413, and no bytes move.
2. **Grant.** `POST …/uploads` (member, `knowledge.import`, CSRF). The workspace comes from the verified membership. The request carries the sha256 and an idempotency key. The response is `{ uploadId, uploadPath }`.
3. **Bytes.** `PUT /api/v1/…/uploads/:id/content`. Only the grantee may send. The server checks size, hash and file signature, and writes to private storage at `workspaces/<ws>/knowledge/uploads/<id>/original.csv`.
4. **Finalize.** `POST …/uploads/:id/finalize`. One transaction re-reads and hashes the stored object, then creates the source, an immutable version, the import (`queued`) and a `parse_import` job. The job row is the outbox.
5. **Parse.** The worker claims the job with `FOR UPDATE SKIP LOCKED` and a 300 s lease. It inventories the file into staging rows and proposes column mappings. An ambiguous `Rate` column gets no guess. Validation issues are recorded, and the import moves to `needs_review`. `metrics.phases` records the parse timings.
6. **Review.** The member maps `Rate` → `price@per_unit` and confirms INR. Each change is a `PATCH` carrying `expectedRevision`; a stale tab gets 409 `version_conflict`. When the member tries to publish, the API returns 403 and the UI explains why.
7. **Publish.** An admin sends `POST …/imports/:id/publish`. One transaction revalidates and writes evidence, entities, facts, commercial observations, aliases, the publication row, the chunk manifest for generation *g*, and an `index_generation` job. Counts after commit: uploaded 1, published 1, search-ready 0.
8. **Structured answer, immediately.** `GET …/retrieval/price?q=M-42 ka price kya hai?`. `priceSubject` reduces the question to `M-42`, which resolves through the alias to the published price observation, with evidence. The answer does not wait for embeddings.
9. **Index.** The worker embeds chunks in batches of 64 through `AiService` (`text-embedding-3-small`, 1536 dimensions). Embedding happens outside transactions. Each batch is written in one CTE, under an eligibility recheck. Generation *g* activates only if the stored chunks match the manifest, `active_generation < g`, and the source is not deleted. Counts then read: search-ready 1.
10. **Teammate.** Another member signs in on another device and refreshes. They see the same source, version, records and evidence from the server. The browser stores no knowledge state.
11. **Isolation.** Workspace B holds the same SKU `M-42`. It gets its own rows. RLS, the explicit `workspace_id` filters and the composite FKs keep each workspace's data, vectors and aliases separate.

## 3. Verification

### Verified locally (this machine, against an isolated Neon database)

- Database: `proxipilot_knowledge_test` on Neon PG 18 with pgvector 0.8. The whole API ran as `proxipilot_app` (NOSUPERUSER, NOBYPASSRLS), so every query went through RLS. Migrations were applied only to that database.
- Integration suite: `npm run test:knowledge`. **21/21 passed** (620 s, mostly network round trips to Neon). It covers RLS and grants, upload limits, ambiguous columns, member 403 and 409 conflicts, distinct counts, the ₹2,000–5,000 by-basis filter, a teammate after refresh, drone duration verdicts ("5 ghante non-stop"), "XYZ ka price", "1,000 units available", 1,000 variants, two tenants with the same SKU, buyer projection, deletion during embedding, out-of-order jobs, provider outage → dead → replay, replay no-op, reindex repair, all six categories including a PDF with an unreadable page, and CSV edge cases.
- Real model: `npm run test:knowledge-semantic` with OpenAI `text-embedding-3-small`. All 7 Hindi/Hinglish/English queries rank the right record first. Two margins are thin: K-11 at 0.010 and the AC service at 0.016.
- Unit tests: server domain 11/11; client knowledge 16/16.
- Builds: server `tsc` is clean; client `tsc` is clean; `next build` succeeds; ESLint is clean on the touched client files.

### Needs a deployed environment

- **Cognito tenant.** Sign-in in tests used the controlled OIDC issuer. Real Cognito sign-in, token refresh and logout were not exercised here.
- **S3.** Tests used the filesystem driver. Bucket privacy, IAM scope and encryption need a check on the deployed bucket.
- **Production worker.** The worker should run as its own process (`worker:prod`) in the same region as the database. Latency to Neon from this machine is about 91 ms per statement, so publishing 1,000 variants took about 21 s here. It should be far faster in-region.
- **Observe metrics and alerts.** The `dead` job count and building-generation age alerts are described in the runbook but are not wired to an alerting system.

## 4. Open items

1. **Dev database.** The development `neondb` does not have `0004` applied yet. Take a branch or snapshot first, then run `npm run db:migrate`. This needs your go-ahead.
2. **Storage driver.** `STORAGE_DRIVER` is not set in `server/.env`, so the default is `s3`. For local dev, set `STORAGE_DRIVER=filesystem` and `STORAGE_FILESYSTEM_ROOT=<private folder>`, or configure S3/MinIO.
3. **SmartUploadPanel visibility.** `SmartUploadPanel` still stages uploads as `internal_only`, which was its existing behaviour. The data is therefore excluded from the buyer projection until someone changes its visibility. Decide whether the default should be `public`.
4. **Thin semantic margins.** Add synonyms or aliases (for example for the "AC" service) if real queries confuse near neighbours.

## 5. Line-by-line audit (AI-readiness pass)

Every file in the upload → parse → stage → map → publish → project → index → retrieve path was read in full before testing. No OpenAI call was made; the suites ran with `AI_PROVIDER=mock`.

### Defects found and fixed

| Area | Defect | Effect before the fix | Fix |
|---|---|---|---|
| `domain/values.ts` money | `parseDecimal` kept the `.` of "Rs." and joined all digits | `Rs. 500` → 0.5, `MRP Rs. 999` → 0.999, `2 x 500` → 2500, with nothing flagged | Numbers are tokenised; a cell with two numbers is invalid ("split it into separate columns") |
| `values.ts` money | No Indian magnitudes or qualifiers | `₹1.5 lakh` → 1.5, `1.2 Cr` → 1.2, `50k` → 50; "onwards" read as exact | lakh/lac/L/crore/cr/k/mn/bn expanded (on both range ends); onwards/+ → `min`, up to → `up_to`, approx → `approx` |
| `values.ts` money | Common Indian forms rejected | `₹1,200/-`, `Rs 1,200 excl. GST`, `₹500 + GST` invalid; "Call for price" invalid | `/-` stripped; tax wording kept as a note (stored in fact conditions), never in the amount; "call for price", "contact us", "negotiable" → `unknown` |
| `values.ts` quantity | The `e` of "available" was read as an exponent | `1,000 units available` invalid | Exponent only when attached to digits |
| `values.ts` dates | `Date.parse` fallback converted through UTC; no calendar check | "5 March 2026" → 2026‑03‑04 on an IST server; 31/02/2026 accepted | Local calendar components; round-trip validation; an unambiguous `MM/DD/YYYY` is read as such |
| `parsing/spreadsheet.ts` | A blank separator row ended the table | The next block's first product row became a header (one product lost, a second table created) | Blocks continue the previous table unless they start with a header of their own; repeated headers and section labels are excluded |
| `spreadsheet.ts` footer | `^total\b` dropped the last row | A last product named "Total Station …" was dropped as a footer | Footer only when every other filled cell is numeric |
| CSV / TXT / MD | UTF-16 (Excel "Unicode Text") rejected as binary | Upload failed with `signature_mismatch` | `parsing/text.ts`: BOM-aware UTF-16 LE/BE decoding, shared by upload check and parsers |
| `parsing/document.ts` PDF | Worker path from `process.cwd()`; table cells merged into one phrase | Parse fails when started from another folder; "Model X-1 ₹1,200" lost its column boundary | Worker resolved from the module; wide gaps joined as ` \| ` (pdfjs 6 has no eval path, so no extra flag is needed) |
| `domain/field-schema.ts` headers | `normalizeHeader` erased non-Latin text | Every Hindi header normalised to `''`, so a remembered mapping for one Hindi header (even a critical price mapping) was applied confidently to any other | Unicode-aware; Devanagari romanised (कीमत → kimat); empty keys never match a template; Hinglish price synonyms added as *ambiguous* (always asked) |
| `domain/mapping.ts` attributes | Two columns could share an attribute key | `dedupeFacts` kept only the first: the second column's data was silently dropped | Fallback `column_<letter>` and per-region unique keys |
| `domain/projection.ts` chunks | A long passage without sentence punctuation stayed one chunk | Chunk could exceed the embedding input limit → provider error → job dead | Whitespace/hard split; every chunk ≤ 1,800 chars; alias header capped |
| Staging audit | `excluded_rows:N` counted every row still in review | Audit trail over-reported exclusions | Records the rows actually excluded |
| Upload finalize | A re-upload changed the live source's visibility before review | Library showed the unpublished visibility while the live version still served the old one | Visibility changes only when the new version is published |

### Checked and found sound

Tenant isolation (`workspace_id` in every query plus RLS), buyer/internal separation at entity, fact, observation and chunk level, commercial values kept out of embedded text, content-hash vector reuse, generation manifest gate and conditional activation, deletion revoking the read path in one transaction, lease/backoff/dead-letter/replay, hybrid retrieval (vector + full-text + trigram aliases, reciprocal rank fusion, Devanagari → Hinglish variants), counts computed over the full eligible set, and per-basis rate grouping.

### Still worth doing later (not defects)

- A cell's tax note is recorded but `price` lookups do not yet say "excl. GST" in the answer.
- Aliases are not visibility-scoped: an alias that came from an internal-only column can still resolve the item for a buyer query (it reveals the item's existence and title, never internal facts).
- Exact vector scan is deliberate; add an ANN index only after a tenant-filtered recall check at real volume.
