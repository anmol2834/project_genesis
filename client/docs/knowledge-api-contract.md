# ProxiPilot Knowledge Center — Frontend-to-Backend API Contract

**Status:** Implemented end to end. The app uses `client/lib/knowledge/api-adapter.ts` against the NestJS
endpoints; the authoritative, current contract and runbook are in
[`server/docs/knowledge-ingestion.md`](../../server/docs/knowledge-ingestion.md).
**Typed Reference Contracts:** `client/lib/knowledge/contracts.ts` and `client/lib/knowledge/adapter.ts`.

> **Where the implementation differs from the original plan below:**
> - Capabilities are `knowledge.read` / `knowledge.import` (all members) and `knowledge.publish` (owner/admin), not `workspace.*`.
> - Idempotency keys and optimistic revisions travel in the JSON body (`idempotencyKey`, `expectedRevision`), not in `Idempotency-Key` / `If-Match` headers. A stale revision returns `409 version_conflict`.
> - Uploads are grant → `PUT` raw bytes to the API → finalize; the API writes to private object storage and re-hashes the stored object.
> - The "Tax, HSN & Billing" and "Custom Company Data" categories were removed; tax rate columns in uploads are ignored (the Tax & GST module owns them).
> - Service-only mode follows the workspace business type (server-owned); there is no toggle endpoint.

### Where each endpoint is used in the app

| Endpoint | Client function | Screen |
| --- | --- | --- |
| `overview`, `sources`, `sources/:id`, `upload-limits`, `uploads/*`, `manual-entries`, `imports/*`, `sources/:id/pin`, `DELETE sources/:id` | `lib/knowledge/api-adapter.ts` (via `hooks.ts`) | Knowledge center, category pages, upload, import review |
| `index-status` | `operations.fetchIndexStatus` → `useIndexStatus` | Knowledge center → **Knowledge Status** (uploaded / published / search-ready counts, indexing progress, jobs needing attention) |
| `jobs/:jobId/replay` | `operations.replayJob` → `useReplayJob` | Knowledge Status → **Retry** (owner/admin) |
| `reindex` | `operations.reconcileIndex` → `useReconcileIndex` | Knowledge Status → **Check index** (report) and **Repair index** (owner/admin, confirmed) |
| `retrieval/search`, `retrieval/price`, `retrieval/availability` | `operations.*` → `useRetrievalCheck` | Knowledge center → **Check an Answer** (buyer view by default; team view for owner/admin) |
| `retrieval/services-by-rate`, `variants`, `continuous-airborne` | not surfaced yet | used by the assistant and the integration tests |

Workspace endpoints used alongside knowledge: `members` (Team modal: role change, remove, leave, transfer ownership via `components/workspace/TeamMemberList.tsx`) and `audit-events` (Diagnostics → **Activity Log**, owner/admin).

Errors are shown through `lib/api/errors.ts#describeApiError`. It shows only known reason codes or a short, single-line server message, and never raw payloads or 5xx details.

---

## 1. Security, Tenancy & Auth Boundaries

1. **Read-Only Authentication & Session Ownership:**
   - Every endpoint lives under `/api/v1/workspaces/{workspaceId}/knowledge/...` behind existing session cookie authentication (`WorkspaceAccessContext`).
   - Backend must derive `userId`, `workspaceId`, `role`, and `capabilities` strictly from the verified session and workspace membership row — **never** trust tenant IDs, roles, or actor emails supplied in request JSON bodies or `localStorage`.
2. **Required Security Headers:**
   - `x-csrf-token`: Required on all mutating `POST`, `PATCH`, `PUT`, `DELETE` calls (via existing `requestJson` helper in `client/lib/api/client.ts`).
   - `Idempotency-Key`: UUID v4 supplied by frontend on file upload initialization, manual entry submissions, and import publish commits to guarantee duplicate-safe retries.
   - `If-Match`: Integer optimistic version or ETag required on `PATCH .../columns/{columnId}` and `POST .../commit`. If another reviewer modified the draft import, server must reject with `409 Conflict` carrying the latest version metadata.
3. **RBAC Capabilities & Redaction:**
   - `workspace.read`: View Overview, Category Detail, Sources, Search status, and Evidence (with `internal_only` cost/margin excerpts masked server-side unless the caller holds `workspace.update` / admin/owner role).
   - `workspace.update` / `member`: Stage drafts, resolve column mappings, submit manual Product / Service / Policy / FAQ / Tax / Brand / Custom records.
   - `owner` / `admin` (`workspace.update`): Commit `publish`, change `visibility = internal_only`, toggle workspace service-only mode, and trigger bulk CSV export (`/rfq-runs/{runId}/export.csv`).

---

## 2. Commercial Zero vs. Blank (`null`) vs. Tax State Rules

Backend parsers, database serialization, and quote evaluators must **never** normalize blank/empty spreadsheet cells to numeric `0` or pre-populate unverified GST percentages:

- **Commercial Value States (`CommercialValueState`):**
  - `numeric`: Explicit verified numeric value (`value > 0`, e.g., `₹29,500`, `18 in stock`).
  - `zero`: Explicit zero stated in source (`value === 0`, `kind: "zero"`, e.g., free AMC site inspection `₹0.00`, explicitly `0` remaining stock).
  - `unknown`: Blank, `"NA"`, `"TBD"`, or unverified ERP sync (`value: null`, `kind: "unknown"` with machine reason: `"blank_in_source" | "not_disclosed" | "unverified" | "pending_survey"`).
- **Tax Classification States (`TaxClassificationState`):**
  - `taxable_verified` | `zero_rated` (0% Export LUT) | `exempt` | `pending_finance_verification`.
  - Newly added or unmapped SKUs in Tax & HSN **must start blank (`pending_finance_verification`)** — never auto-guess 18% GST.

---

## 3. Screen-by-Screen Endpoints

| Screen | Method & Path | Purpose & Pagination |
| :--- | :--- | :--- |
| **Knowledge Hub Overview** | `GET /api/v1/workspaces/{workspaceId}/knowledge/overview` | Onboarding readiness (`companyInfoReady`, `productsOrServicesReady`, `serviceOnlyMode`), per-category summaries across all 8 categories, pending review queue, recent imports, format adapter capabilities. |
| **Onboarding Mode Toggle** | `PATCH /api/v1/workspaces/{workspaceId}/knowledge/settings` | Toggle `serviceOnlyMode` boolean (allowing service-only businesses to satisfy `Products & Services` via `ServiceOfferingSubmission`). |
| **Category Sources List** | `GET /api/v1/workspaces/{workspaceId}/knowledge/categories/{categorySlug}/sources?q=&status=&cursor=&limit=20` | Cursor-paginated list of sources in a category preserving distinct `uploadedAtIso`, `effectiveFromIso`/`effectiveToIso`, and `commercialUpdatedAtIso`. |
| **Source Detail & Records** | `GET /api/v1/workspaces/{workspaceId}/knowledge/sources/{sourceId}?cursor=&limit=25` | Full version history + paginated normalized rows, commercial/tax states, and inline `EvidenceReference` locators. |
| **Pin Priority Source** | `PATCH /api/v1/workspaces/{workspaceId}/knowledge/sources/{sourceId}` | Toggle `priorityPinned` (`If-Match` / `x-csrf-token`). |
| **Stage Upload / Multipart Init** | `POST /api/v1/workspaces/{workspaceId}/knowledge/imports` | Initializes upload with `Idempotency-Key`, file digest, size, category slug, and `visibility`. Returns presigned upload URL + initial `importId`. |
| **Manual / Service / Product Submit** | `POST /api/v1/workspaces/{workspaceId}/knowledge/entries` | Accepts typed `ServiceOfferingSubmission`, `ProductVariantSubmission`, or category-specific manual record (validating zero vs blank & visibility). |
| **Import Run Detail** | `GET /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}` | Returns multi-sheet inventory, excluded regions (`internal_only` formulas), column proposals with candidate target fields & clickable sample cell evidence, blocking vs warning issues, impact preview, and progress bars. |
| **Import SSE Progress Stream** | `GET /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}/events` | Server-Sent Events stream emitting `stage_progress` (`uploadPercent`, `processingPercent`, `indexingPercent`), `importState`, and `searchIndexState` transitions. |
| **Update Column Mapping** | `PATCH /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}/columns/{columnId}` | Disambiguates columns (e.g., `"Rate"` -> `dealer_net_price` vs `mrp_price`), applies split/combine rules, creates custom typed fields, or skips with reason. Requires `If-Match`. |
| **Change Import Currency / Sheet Routing** | `PATCH /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}` | Updates `currency` (server reopens **only** price-sensitive columns while keeping non-price columns confirmed), sheet target category routing, or `publishMode` (`incremental_merge` vs `full_replacement`). |
| **Resolve Review Issue** | `POST /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}/issues/{issueId}/resolve` | Marks blocking/warning issue resolved with reviewer audit stamp. |
| **Commit Publication** | `POST /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}/commit` | Requires `If-Match: "{version}"`, supports `publishValidOnly: boolean`, returns `published_not_indexed` while vector/lexical indexing completes asynchronously until `search_ready`. |
| **Retry Failed Worker Job** | `POST /api/v1/workspaces/{workspaceId}/knowledge/imports/{importId}/retry` | Safe idempotent retry of a retryable parsing or indexing worker failure. |
| **Retrieval Scenario Inspection** | `POST /api/v1/workspaces/{workspaceId}/knowledge/retrieval/inspect` | Evaluates natural/Hinglish query, returns hard constraints, soft preferences, alias normalization, per-requirement `supported | contradicted | unknown` checks, freshness warnings, and clickable evidence references. |
| **Mixed RFQ Batch Lines** | `GET /api/v1/workspaces/{workspaceId}/knowledge/rfq-runs/{runId}/lines?status=&q=&cursor=&limit=25` | Paginated (25 rows/page) reconciled accounting across large (1,000+ line) mixed RFQs where `matched + needs_disambiguation + unmatched + failed_retryable + processing_batch === total`. |
| **Retry / Advance / Export RFQ** | `POST /api/v1/workspaces/{workspaceId}/knowledge/rfq-runs/{runId}/retry-failed` & `POST .../advance-batch` & `GET .../export.csv` | Re-runs retryable failures, advances queued lines, and exports reconciled quote CSV for authorized roles. |

---

## 4. Three Compact Payload Examples

### Example A: Import Run with Ambiguous Column & Evidence Reference
```json
{
  "importId": "imp-rate-ambiguity",
  "version": 3,
  "importState": "awaiting_column_mapping",
  "searchIndexState": "not_indexed",
  "currency": "INR",
  "progress": { "uploadPercent": 100, "processingPercent": 100, "indexingPercent": 0 },
  "columns": [
    {
      "columnId": "col-rate",
      "sheetName": "Valves Price Book",
      "sourceHeader": "Rate",
      "status": "ambiguous",
      "confidence": 0.44,
      "selectedTargetField": null,
      "candidateTargetFields": [
        { "key": "dealer_net_price", "label": "Dealer Net Price (B2B Quote Base)", "dataType": "currency" },
        { "key": "mrp_price", "label": "Consumer MRP (List Ceiling)", "dataType": "currency" }
      ],
      "sampleCells": [
        {
          "rowNumber": 2,
          "cellAddress": "E2",
          "rawValue": "29500",
          "evidence": {
            "locatorKind": "sheet_cell",
            "fileName": "Valves_Master_RateCard_2026.xlsx",
            "fileVersion": "v3 (draft)",
            "sheetName": "Valves Price Book",
            "cellAddress": "E2",
            "rawCellType": "number",
            "rawExcerpt": "E2 = 29500 (INR format #,##0)",
            "normalizedValue": "₹29,500.00 (Unmapped Rate)",
            "visibility": "buyer_facing"
          }
        }
      ]
    }
  ]
}
```

### Example B: Honest Service vs. Explicit Zero vs. Unknown (`null`) Record
```json
{
  "id": "rec-pune-commissioning",
  "categorySlug": "products-services",
  "title": "Weekend Onsite Pneumatic Actuator Commissioning (Pune)",
  "subtitle": "SRV-PUNE-6H · 6h Package",
  "priceState": { "kind": "numeric", "value": 18500, "formatted": "₹18,500 / visit" },
  "stockState": { "kind": "unknown", "value": null, "reason": "pending_survey" },
  "visibility": "buyer_facing",
  "commercialUpdatedAtIso": "2026-12-03T11:20:00Z"
}
```

### Example C: 409 Optimistic Concurrency Version Conflict Error
```json
{
  "error": {
    "code": "IMPORT_VERSION_CONFLICT",
    "message": "Another teammate saved v4 of Valves_Master_RateCard_2026.xlsx while you were editing v3.",
    "expectedVersion": 3,
    "latestVersion": 4,
    "retryable": true
  }
}
```

---

## 5. Development Preview Switch & Walkthrough Verification

- **Preview Guardrail:** Controlled by `isPreviewBuildAllowed()` (`process.env.NODE_ENV !== "production"`). Production builds compile directly against the backend adapter (`createBackendKnowledgeAdapter()`). When disconnected, the UI displays **"Knowledge Service Not Connected"**, keeps chosen browser files labeled **"Selected locally"**, renders `"Unavailable"` for server totals, and throws `KnowledgeServiceDisconnectedError` on unimplemented mutations.
- **Walkthrough 1 (Rate vs MRP Disambiguation):** Navigate to `/w/[slug]/knowledge/imports/imp-rate-ambiguity`, inspect cell `E2`, map `"Rate"` -> `Dealer Net Price`, resolve reserved stock & promo issues, test Currency Switch & Conflict/Retry simulation, and click **Publish & Make Search Ready**.
- **Walkthrough 2 (Hinglish & 1,000-Line Mixed RFQ):** Navigate to `/w/[slug]/knowledge/test-retrieval`, inspect candidate checks and `Unknown` blank-price evidence on scenario queries, then switch to the **1,000-Line Mixed RFQ Workbench** to filter, paginate (25 rows/page), retry failed lines, advance batches, and verify `matched + needs_disambiguation + unmatched + failed_retryable + processing_batch === 1000`.
