import { Inject, Logger, Module, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { withSystemWorkerContext } from '../../infrastructure/database/rls/tenant-context.js';
import { q } from './knowledge.db.js';
import { ConfigService } from '@nestjs/config';
import { AiModule } from '../../infrastructure/ai/ai.module.js';
import { ColumnModelService } from './services/column-model.service.js';
import { KnowledgeCapabilityService } from './services/knowledge-capability.service.js';
import { KnowledgeIndexService } from './services/knowledge-index.service.js';
import { KnowledgeJobsService } from './services/knowledge-jobs.service.js';
import { KnowledgePublicationService } from './services/knowledge-publication.service.js';
import { KnowledgeReadService } from './services/knowledge-read.service.js';
import { KnowledgeRetrievalService } from './services/knowledge-retrieval.service.js';
import { type ImportDrafts, KnowledgeStagingService } from './services/knowledge-staging.service.js';
import { KnowledgeUploadService } from './services/knowledge-upload.service.js';

const SERVICES = [
  ColumnModelService,
  KnowledgeJobsService,
  KnowledgeUploadService,
  KnowledgeStagingService,
  KnowledgePublicationService,
  KnowledgeIndexService,
  KnowledgeCapabilityService,
  KnowledgeReadService,
  KnowledgeRetrievalService,
];

/**
 * Knowledge ingestion services shared by the API and the worker process.
 * Database, storage and config modules are global in both entry points;
 * the AI adapter is imported explicitly.
 */
@Module({
  imports: [AiModule],
  providers: SERVICES,
  exports: SERVICES,
})
export class KnowledgeCoreModule implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(KnowledgeCoreModule.name);

  constructor(
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(KnowledgeStagingService) private readonly staging: KnowledgeStagingService,
    @Inject(KnowledgeIndexService) private readonly index: KnowledgeIndexService,
    @Inject(KnowledgeCapabilityService) private readonly capabilities: KnowledgeCapabilityService,
    @Inject(KnowledgePublicationService) private readonly publication: KnowledgePublicationService,
    @Inject(ColumnModelService) private readonly columnModel: ColumnModelService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  private get automatic(): boolean {
    return this.config.get<boolean>('knowledge.autoMap', true) && this.config.get<boolean>('knowledge.workerInApi', false);
  }

  /**
   * Imports left in review by an earlier version (questions instead of
   * automatic decisions) are re-mapped and, when clean, published. Runs in
   * the background once per start, in the process that runs the worker.
   */
  onApplicationBootstrap(): void {
    if (!this.automatic) return;
    // Warm up the local ONNX column mapper in the background so the first
    // upload doesn't wait ~3.5 s for cold model initialization.
    setTimeout(() => void this.columnModel.embedder().catch(() => undefined), 500).unref?.();
    setTimeout(() => void this.sweepPendingImports(), 3_000).unref?.();
  }

  async sweepPendingImports(): Promise<number> {
    let done = 0;
    try {
      const pending = await withSystemWorkerContext(this.database.getDb(), (tx) =>
        q<{ id: string; workspace_id: string }>(
          tx,
          sql`SELECT i.id, i.workspace_id FROM knowledge_imports i
              JOIN knowledge_source_versions v ON v.workspace_id = i.workspace_id AND v.id = i.source_version_id
              JOIN knowledge_sources s ON s.workspace_id = i.workspace_id AND s.id = i.source_id
              WHERE i.status IN ('needs_review', 'ready') AND v.format <> 'manual' AND s.deleted_at IS NULL
              ORDER BY i.updated_at LIMIT 200`,
        ),
      );
      for (const imp of pending) {
        try {
          if (!(await this.staging.reapplyAutoMapping(imp.workspace_id, imp.id))) continue;
          done += 1;
          if (this.config.get<boolean>('knowledge.autoPublish', true)) await this.publication.autoPublish(imp.workspace_id, imp.id);
        } catch (error) {
          this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Could not re-map a pending import');
        }
      }
      if (done) this.logger.log({ imports: done }, 'Pending imports re-mapped automatically');
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Pending import sweep failed');
    }
    return done;
  }

  onModuleInit(): void {
    this.jobs.register('parse_import', async (job) => {
      let validated: { drafts: ImportDrafts; revision: number } | undefined;
      const result = await this.staging.runParseJob(job, {
        onValidated: (state) => {
          validated = state;
        },
      });
      // Upload → parse → map → publish → index, with no manual step.
      if (this.config.get<boolean>('knowledge.autoPublish', true) && this.config.get<boolean>('knowledge.autoMap', true) && job.ref_id && !result.skipped) {
        return { ...result, autoPublish: await this.publication.autoPublish(job.workspace_id, job.ref_id, validated) };
      }
      return result;
    });
    this.jobs.register('index_generation', (job, ctx) => this.index.runIndexJob(job, ctx.extendLease));
    this.jobs.register('enrich_capabilities', (job, ctx) => this.capabilities.runEnrichCapabilitiesJob(job, ctx.extendLease));
  }
}
