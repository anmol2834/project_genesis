/**
 * Correlated monotonic span recorder & absolute request deadline budget (§2, §3).
 *
 * Strictly safe for production logging: records redacted IDs, timings, counts,
 * token usage, and fallback reasons — never raw prompts, file contents, PII, or secrets.
 */
import { randomUUID } from 'node:crypto';

export class RequestDeadlineError extends Error {
  readonly code = 'request_deadline_exceeded';
  constructor(
    readonly stage: string,
    readonly elapsedMs: number,
  ) {
    super(`Request deadline exceeded during ${stage} after ${Math.round(elapsedMs)}ms`);
    this.name = 'RequestDeadlineError';
  }
}

export class RequestBudget {
  readonly startedMonoMs: number;
  readonly deadlineMonoMs: number;
  readonly totalBudgetMs: number;
  readonly controller: AbortController;

  constructor(totalBudgetMs: number, parentSignal?: AbortSignal) {
    this.startedMonoMs = performance.now();
    this.totalBudgetMs = Math.max(250, totalBudgetMs);
    this.deadlineMonoMs = this.startedMonoMs + this.totalBudgetMs;
    this.controller = new AbortController();
    if (parentSignal) {
      if (parentSignal.aborted) this.controller.abort(parentSignal.reason);
      else parentSignal.addEventListener('abort', () => this.controller.abort(parentSignal.reason), { once: true });
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  elapsedMs(): number {
    return Number((performance.now() - this.startedMonoMs).toFixed(2));
  }

  remainingMs(): number {
    return Math.max(0, Math.round(this.deadlineMonoMs - performance.now()));
  }

  isExpired(): boolean {
    return this.controller.signal.aborted || performance.now() >= this.deadlineMonoMs;
  }

  /** Computes a safe bounded timeout for a child provider/DB operation. */
  childTimeoutMs(capMs: number, minRequiredMs = 250): number | null {
    const rem = this.remainingMs();
    if (rem < minRequiredMs || this.controller.signal.aborted) return null;
    return Math.min(capMs, rem);
  }

  assertWithinBudget(stage: string): void {
    if (this.isExpired()) {
      throw new RequestDeadlineError(stage, this.elapsedMs());
    }
  }

  abort(reason?: string): void {
    if (!this.controller.signal.aborted) {
      this.controller.abort(reason ?? 'cancelled');
    }
  }
}

export interface SpanRecord {
  name: string;
  startOffsetMs: number;
  durationMs: number;
  meta?: Record<string, string | number | boolean | null>;
}

export interface TelemetrySummary {
  correlationId: string;
  totalDurationMs: number;
  dbRoundTrips: number;
  dbExecMs: number;
  rowsRead: number;
  embeddingBatches: number;
  embeddingInputs: number;
  promptTokens: number;
  completionTokens: number;
  ttftMs: number | null;
  validationFailures: number;
  s3ReadMs: number;
  parseMs: number;
  ocrMs: number;
  firstSavedLineMs: number | null;
  fallbackReason: string | null;
  estimatedCostUsd: number;
  spans: SpanRecord[];
}

export function estimateTokenCostUsd(model: string | null, promptTokens: number, completionTokens: number): number {
  if (!model || (promptTokens <= 0 && completionTokens <= 0)) return 0;
  const m = model.toLowerCase();
  if (m.includes('embedding-3-small')) return Number(((promptTokens / 1_000_000) * 0.02).toFixed(6));
  if (m.includes('embedding-3-large')) return Number(((promptTokens / 1_000_000) * 0.13).toFixed(6));
  // Economical chat model default rates (gpt-4o-mini / gpt-5-mini ballpark)
  const inPerM = m.includes('mini') || m.includes('nano') ? 0.15 : 2.5;
  const outPerM = m.includes('mini') || m.includes('nano') ? 0.6 : 10.0;
  return Number((((promptTokens / 1_000_000) * inPerM) + ((completionTokens / 1_000_000) * outPerM)).toFixed(6));
}

export class SpanRecorder {
  readonly correlationId: string;
  readonly startedMonoMs: number;
  private readonly spans: SpanRecord[] = [];
  dbRoundTrips = 0;
  dbExecMs = 0;
  rowsRead = 0;
  embeddingBatches = 0;
  embeddingInputs = 0;
  promptTokens = 0;
  completionTokens = 0;
  ttftMs: number | null = null;
  validationFailures = 0;
  s3ReadMs = 0;
  parseMs = 0;
  ocrMs = 0;
  firstSavedLineMs: number | null = null;
  fallbackReason: string | null = null;
  estimatedCostUsd = 0;

  constructor(correlationId?: string) {
    this.correlationId = (correlationId && correlationId.trim().slice(0, 64)) || randomUUID().slice(0, 16);
    this.startedMonoMs = performance.now();
  }

  async measure<T>(
    name: string,
    fn: () => Promise<T>,
    meta?: Record<string, string | number | boolean | null>,
  ): Promise<T> {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      this.spans.push({
        name,
        startOffsetMs: Number((t0 - this.startedMonoMs).toFixed(2)),
        durationMs: Number((performance.now() - t0).toFixed(2)),
        ...(meta ? { meta } : {}),
      });
    }
  }

  recordSpan(name: string, durationMs: number, meta?: Record<string, string | number | boolean | null>): void {
    this.spans.push({
      name,
      startOffsetMs: Number(Math.max(0, performance.now() - this.startedMonoMs - durationMs).toFixed(2)),
      durationMs: Number(durationMs.toFixed(2)),
      ...(meta ? { meta } : {}),
    });
  }

  recordModelUsage(model: string | null, promptTokens: number, completionTokens: number, durationMs?: number): void {
    this.promptTokens += promptTokens;
    this.completionTokens += completionTokens;
    this.estimatedCostUsd = Number((this.estimatedCostUsd + estimateTokenCostUsd(model, promptTokens, completionTokens)).toFixed(6));
    if (this.ttftMs === null && durationMs !== undefined) {
      this.ttftMs = Number(durationMs.toFixed(2));
    }
  }

  markFirstSavedLine(): void {
    if (this.firstSavedLineMs === null) {
      this.firstSavedLineMs = Number((performance.now() - this.startedMonoMs).toFixed(2));
    }
  }

  summary(): TelemetrySummary {
    return {
      correlationId: this.correlationId,
      totalDurationMs: Number((performance.now() - this.startedMonoMs).toFixed(2)),
      dbRoundTrips: this.dbRoundTrips,
      dbExecMs: Number(this.dbExecMs.toFixed(2)),
      rowsRead: this.rowsRead,
      embeddingBatches: this.embeddingBatches,
      embeddingInputs: this.embeddingInputs,
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
      ttftMs: this.ttftMs,
      validationFailures: this.validationFailures,
      s3ReadMs: Number(this.s3ReadMs.toFixed(2)),
      parseMs: Number(this.parseMs.toFixed(2)),
      ocrMs: Number(this.ocrMs.toFixed(2)),
      firstSavedLineMs: this.firstSavedLineMs,
      fallbackReason: this.fallbackReason,
      estimatedCostUsd: this.estimatedCostUsd,
      spans: this.spans.slice(0, 40),
    };
  }
}
