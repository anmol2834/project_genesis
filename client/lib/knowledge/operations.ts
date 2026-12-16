/**
 * Server-only knowledge operations: index health, repair, and job replay.
 * These exist only on the API (there is no in-memory equivalent), so they live
 * beside the data adapter instead of inside it.
 *
 * Every call is scoped to one workspace by URL; the server re-derives the
 * workspace from the verified membership and enforces the capability.
 */
import { apiRequest } from "@/lib/api/client";
import type { KnowledgeScope } from "./adapter";

const base = (scope: Pick<KnowledgeScope, "workspaceId">) =>
  `/api/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/knowledge`;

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
