import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '../../../infrastructure/database/database.service.js';
import type { StorageService } from '../../../infrastructure/storage/storage.service.js';
import type { ColumnModelService } from './column-model.service.js';
import { KnowledgeStagingService } from './knowledge-staging.service.js';

function makeSnapshotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'imp-1',
    workspace_id: 'ws-1',
    source_id: 'src-1',
    source_version_id: 'ver-1',
    category_slug: 'products-services',
    business_type: 'product',
    status: 'needs_review',
    stage: 'publishing',
    processing_pct: 85,
    source_currency: 'INR',
    currency_confirmed: true,
    total_rows: 5104,
    total_passages: 0,
    revision: 2,
    publish_mode: 'incremental_merge',
    error_code: null,
    error_message: null,
    created_by: 'usr-1',
    updated_at: '2026-12-12T00:00:00.000Z',
    display_name: 'dolphy_product.xlsx',
    format: 'xlsx',
    object_key: 'k',
    sha256: 'abc',
    source_deleted_at: null,
    gen_expected_chunks: null,
    gen_embedded_chunks: null,
    gen_status: null,
    gen_last_error: null,
    parse_job_status: 'running',
    parse_job_last_error: null,
    index_job_status: null,
    index_job_last_error: null,
    ...overrides,
  };
}

describe('KnowledgeStagingService view telemetry', () => {
  it('exposes processing state atomically during auto-publish and transitions cleanly to search_ready', async () => {
    const staging = new KnowledgeStagingService(
      {} as DatabaseService,
      {} as StorageService,
      { get: vi.fn((_k: string, d: unknown) => d) } as unknown as ConfigService,
      {} as ColumnModelService,
    );

    const runWith = async (snapshot: Record<string, unknown>, outcomes: Array<{ outcome: string; n: number }>) => {
      const queries = [snapshot, [], [], [], [], outcomes];
      const tx = {
        execute: vi.fn(async () => {
          const next = queries.shift();
          return { rows: next === undefined ? [] : Array.isArray(next) ? next : [next] };
        }),
      };
      return staging.view(tx as never, 'ws-1', 'imp-1');
    };

    // Even if parse_job_status flips right at commit while stage is still publishing, never flash needs_review.
    const mid = await runWith(
      makeSnapshotRow({ status: 'needs_review', stage: 'publishing', processing_pct: 85, parse_job_status: 'succeeded' }),
      [{ outcome: 'pending', n: 5104 }],
    );
    expect(mid.importState).toBe('processing');
    expect(mid.importStage).toBe('publishing');
    expect(mid.processingProgressPct).toBe(85);

    // Live vector embedding progress climbs smoothly.
    const indexing = await runWith(
      makeSnapshotRow({
        status: 'published',
        stage: 'published',
        processing_pct: 100,
        gen_expected_chunks: 5101,
        gen_embedded_chunks: 2550,
        gen_status: 'building',
        parse_job_status: 'succeeded',
        index_job_status: 'running',
      }),
      [{ outcome: 'accepted', n: 5101 }],
    );
    expect(indexing.importState).toBe('published');
    expect(indexing.indexState).toBe('indexing');
    expect(indexing.indexingProgressPct).toBe(50);
    expect(indexing.expectedChunks).toBe(5101);
    expect(indexing.embeddedChunks).toBe(2550);

    // Terminal activation signals search_ready at 100%.
    const done = await runWith(
      makeSnapshotRow({
        status: 'published',
        stage: 'published',
        processing_pct: 100,
        gen_expected_chunks: 5101,
        gen_embedded_chunks: 5101,
        gen_status: 'active',
        parse_job_status: 'succeeded',
        index_job_status: 'succeeded',
      }),
      [{ outcome: 'accepted', n: 5101 }],
    );
    expect(done.importState).toBe('published');
    expect(done.indexState).toBe('search_ready');
    expect(done.indexingProgressPct).toBe(100);

    // A dead parse job must transition importState to failed (never hang forever in processing).
    const dead = await runWith(
      makeSnapshotRow({
        status: 'processing',
        stage: 'mapping',
        processing_pct: 40,
        parse_job_status: 'dead',
        parse_job_last_error: 'transient failure',
      }),
      [],
    );
    expect(dead.importState).toBe('failed');
    expect(dead.errorCode).toBe('processing_failed');
    expect(dead.errorMessage).toBeTruthy();
  });

  it('retryImport requires stored original bytes and re-queues a failed import cleanly', async () => {
    const failedRow = makeSnapshotRow({
      status: 'failed',
      stage: 'failed',
      processing_pct: 40,
      error_code: 'processing_failed',
      error_message: 'Previous upload failed.',
    });

    // 1) Missing file bytes AND zero staged rows -> clean 409 reupload_required
    let missingTxCall = 0;
    const dbMissing = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
        missingTxCall += 1;
        if (missingTxCall === 1) {
          return fn({ execute: vi.fn(async () => ({ rows: [failedRow] })) });
        }
        return fn({ execute: vi.fn(async () => ({ rows: [{ n: 0 }] })) });
      }),
    } as unknown as DatabaseService;
    const storageMissing = {
      getObjectBuffer: vi.fn(async () => {
        throw new Error('NoSuchKey');
      }),
    };
    const stagingMissing = new KnowledgeStagingService(
      dbMissing,
      storageMissing as never,
      { get: vi.fn((_k: string, d: unknown) => d) } as unknown as ConfigService,
      {} as ColumnModelService,
    );
    await expect(stagingMissing.retryImport('ws-1', 'usr-1', 'imp-1')).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'reupload_required' }),
    });

    // 2) Missing file bytes WITH recoverable staged rows -> re-validates from staged units without requiring reupload
    let recoverTxCall = 0;
    const recoveredSnapshot = makeSnapshotRow({
      status: 'needs_review',
      stage: 'validate',
      processing_pct: 80,
      parse_job_status: 'succeeded',
    });
    const dbRecover = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
        recoverTxCall += 1;
        if (recoverTxCall === 1) {
          return fn({ execute: vi.fn(async () => ({ rows: [failedRow] })) });
        }
        if (recoverTxCall === 2) {
          const steps = [[{ n: 12 }], []];
          return fn({ execute: vi.fn(async () => ({ rows: steps.shift() ?? [] })) });
        }
        const viewSteps = [[recoveredSnapshot], [], [], [], [], [{ outcome: 'accepted', n: 12 }]];
        return fn({ execute: vi.fn(async () => ({ rows: viewSteps.shift() ?? [] })) });
      }),
    } as unknown as DatabaseService;
    const stagingRecover = new KnowledgeStagingService(
      dbRecover,
      storageMissing as never,
      { get: vi.fn((_k: string, d: unknown) => d) } as unknown as ConfigService,
      {} as ColumnModelService,
    );
    vi.spyOn(stagingRecover, 'validate').mockResolvedValueOnce(undefined as never);
    const recoveredView = await stagingRecover.retryImport('ws-1', 'usr-1', 'imp-1');
    expect(recoveredView.importState).toBe('needs_review');

    // Stored bytes exist → resets import, source version, and job to queued
    let txCalls = 0;
    const queuedSnapshot = makeSnapshotRow({
      status: 'queued',
      stage: 'queued',
      processing_pct: 0,
      parse_job_status: 'queued',
    });
    const dbOk = {
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => {
        txCalls += 1;
        if (txCalls === 1) {
          return fn({ execute: vi.fn(async () => ({ rows: [failedRow] })) });
        }
        const results = [
          [failedRow], // loadImport FOR UPDATE
          [], // UPDATE knowledge_imports
          [], // UPDATE knowledge_source_versions
          [], // INSERT/UPSERT knowledge_jobs
          [], // audit
          [queuedSnapshot], // view snapshot
          [], // regions
          [], // columns
          [], // issues
          [], // samples
          [], // outcomes
        ];
        return fn({
          execute: vi.fn(async () => ({ rows: results.shift() ?? [] })),
        });
      }),
    } as unknown as DatabaseService;
    const storageOk = {
      getObjectBuffer: vi.fn(async () => Buffer.from('excel-bytes')),
    };
    const stagingOk = new KnowledgeStagingService(
      dbOk,
      storageOk as never,
      { get: vi.fn((_k: string, d: unknown) => d) } as unknown as ConfigService,
      {} as ColumnModelService,
    );
    const view = await stagingOk.retryImport('ws-1', 'usr-1', 'imp-1');
    expect(view.importState).toBe('processing');
    expect(view.errorMessage).toBeNull();
  });
});
