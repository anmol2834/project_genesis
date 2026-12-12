/**
 * Server-only knowledge operations: index health, repair, job replay and
 * "what would a buyer get?" retrieval checks. These exist only on the API
 * (there is no in-memory equivalent), so they live beside the data adapter
 * instead of inside it.
 *
 * Every call is scoped to one workspace by URL; the server re-derives the
 * workspace from the verified membership and enforces the capability.
 */
import { apiRequest } from "@/lib/api/client";
import type { KnowledgeScope } from "./adapter";

const base = (scope: Pick<KnowledgeScope, "workspaceId">) =>
  `/api/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/knowledge`;

/** `buyer` never includes internal-only sources, records or fields. */
export type RetrievalProjection = "buyer" | "internal";

/* ------------------------------------------------------------ index -- */

export type GenerationStatus = "building" | "ready" | "failed" | "active" | (string & {});
export type JobKind = "parse_import" | "index_generation" | "reindex_workspace" | (string & {});
export type JobStatus = "queued" | "running" | "failed" | "dead" | (string & {});

export interface IndexGenerationView {
  sourceId: string;
  sourceName: string;
  generation: number;
  status: GenerationStatus;
  expectedChunks: number;
  embeddedChunks: number;
  lagSeconds: number;
  servingGeneration: number;
  lastError: string | null;
}

export interface JobAttentionView {
  jobId: string;
  kind: JobKind;
  status: "failed" | "dead" | (string & {});
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  sourceId: string | null;
  sourceName: string | null;
  failedAt: string;
}

export interface IndexStatusResponse {
  model: string;
  /** Failed or dead jobs that will not run again without a replay. */
  attention?: JobAttentionView[];
  generations: IndexGenerationView[];
  jobs: { kind: JobKind; status: JobStatus; count: number; oldestQueuedAt: string | null }[];
}

export interface ReconcileSourceReport {
  sourceId: string;
  activeGeneration: number;
  latestGeneration: number | null;
  missingVectors: number;
  inactiveReferences: number;
  failedGenerations: number;
  pendingJobs: number;
  staleManifest: boolean;
  /** "none" | "repair needed" | "waiting for running job" | "rebuild generation N (M chunks)" */
  action: string;
}

export interface ReconcileResponse {
  model: string;
  sources: ReconcileSourceReport[];
}

export function fetchIndexStatus(scope: KnowledgeScope): Promise<IndexStatusResponse> {
  return apiRequest(`${base(scope)}/index-status`);
}

/** `repair: false` only reports; `repair: true` writes new generations where needed. */
export function reconcileIndex(
  scope: KnowledgeScope,
  body: { repair: boolean; sourceId?: string; force?: boolean },
): Promise<ReconcileResponse> {
  return apiRequest(`${base(scope)}/reindex`, { method: "POST", body: JSON.stringify(body) });
}

export function replayJob(scope: KnowledgeScope, jobId: string): Promise<{ replayed: boolean }> {
  return apiRequest(`${base(scope)}/jobs/${encodeURIComponent(jobId)}/replay`, { method: "POST" });
}

/* -------------------------------------------------------- retrieval -- */

export interface EntityRef {
  entityId: string;
  code: string;
  title: string;
}

export interface SearchHit {
  chunkId: string;
  entityId: string | null;
  title: string | null;
  content: string;
  evidenceId: string | null;
  score: number;
  vectorRank: number | null;
  lexicalRank: number | null;
}

export interface SearchResponse {
  model: string;
  queryVariants: string[];
  items: SearchHit[];
}

export type PriceAnswer =
  | { status: "not_found"; reason?: string }
  | { status: "ambiguous"; reason: string; candidates: EntityRef[] }
  | { status: "unknown"; entity: EntityRef }
  | {
      status: "ok" | "stale";
      staleReason: string | null;
      entity: EntityRef;
      price: {
        amount: string | null;
        currency: string | null;
        basis: string | null;
        scope: string | null;
        minQuantity: string | null;
        validTo: string | null;
        observedAt: string;
        evidenceId: string;
      };
    };

export type AvailabilityAnswer =
  | { status: "not_found"; candidates?: EntityRef[] }
  | { status: "ambiguous"; candidates: EntityRef[] }
  | { status: "unknown"; entity: EntityRef; reason: string }
  | {
      status: "sufficient" | "insufficient";
      entity: EntityRef;
      requested: string;
      quantity: string | null;
      unit: string | null;
      location: string | null;
      basis: string;
      observedAt: string;
      evidenceId: string;
      caveat: string | null;
    };

const qs = (params: Record<string, string | number | undefined>) => {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") out.set(k, String(v));
  return out.toString();
};

export function searchKnowledge(
  scope: KnowledgeScope,
  input: { q: string; projection: RetrievalProjection; k?: number },
): Promise<SearchResponse> {
  return apiRequest(`${base(scope)}/retrieval/search?${qs({ q: input.q, projection: input.projection, k: input.k })}`);
}

export function lookupPrice(
  scope: KnowledgeScope,
  input: { q: string; projection: RetrievalProjection },
): Promise<PriceAnswer> {
  return apiRequest(`${base(scope)}/retrieval/price?${qs({ q: input.q, projection: input.projection })}`);
}

export function checkAvailability(
  scope: KnowledgeScope,
  input: { q: string; quantity: string; projection: RetrievalProjection },
): Promise<AvailabilityAnswer> {
  return apiRequest(
    `${base(scope)}/retrieval/availability?${qs({ q: input.q, quantity: input.quantity, projection: input.projection })}`,
  );
}
