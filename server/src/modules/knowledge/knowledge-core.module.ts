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
import { KnowledgeRemediationService } from './services/knowledge-remediation.service.js';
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
  KnowledgeRemediationService,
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

  private workerBootstrapped = false;

  private get autoMapEnabled(): boolean {
    return this.config.get<boolean>('knowledge.autoMap', true);
  }

  /**
   * Warms the local column embedder and recovers imports stranded in
   * needs_review/ready when automatic mode is enabled. Invoked both when
   * workerInApi=true (API dev mode) and from WorkerModule (standalone worker).
   */
  warmUpAndRecover(): void {
    if (this.workerBootstrapped || !this.autoMapEnabled) return;
    this.workerBootstrapped = true;
    setTimeout(() => void this.columnModel.embedder().catch(() => undefined), 500).unref?.();
    setTimeout(() => void this.sweepPendingImports(), 3_000).unref?.();
    setInterval(() => void this.sweepPendingImports(), 5 * 60_000).unref?.();
  }

  onApplicationBootstrap(): void {
    if (!this.config.get<boolean>('knowledge.workerInApi', false)) return;
    this.warmUpAndRecover();
  }

  async sweepPendingImports(): Promise<number> {
    let done = 0;
    try {
      const pending = await withSystemWorkerContext(this.database.getDb(), (tx) =>
        q<{ id: string; workspace_id: string; status: string }>(
          tx,
          sql`SELECT i.id, i.workspace_id, i.status FROM knowledge_imports i
              JOIN knowledge_source_versions v ON v.workspace_id = i.workspace_id AND v.id = i.source_version_id
              JOIN knowledge_sources s ON s.workspace_id = i.workspace_id AND s.id = i.source_id
              WHERE i.status IN ('needs_review', 'ready') AND v.format <> 'manual' AND s.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM knowledge_jobs j
                  WHERE j.workspace_id = i.workspace_id AND j.kind = 'parse_import' AND j.ref_id = i.id AND j.status IN ('queued','running')
                )
              ORDER BY i.updated_at LIMIT 200`,
        ),
      );
      for (const imp of pending) {
        try {
          const remapped = await this.staging.reapplyAutoMapping(imp.workspace_id, imp.id);
          if (remapped) done += 1;
          // Recover imports stranded in 'ready' (e.g. crash after staging commit before autoPublish)
          if (this.config.get<boolean>('knowledge.autoPublish', true) && (remapped || imp.status === 'ready')) {
            const res = await this.publication.autoPublish(imp.workspace_id, imp.id);
            if (res.published && !remapped) done += 1;
          }
        } catch (error) {
          this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Could not recover pending import');
        }
      }
      if (done) this.logger.log({ imports: done }, 'Pending imports recovered automatically');
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'Pending import sweep failed');
    }
    return done;
  }

  onModuleInit(): void {
    this.jobs.onStart(() => this.warmUpAndRecover());
    this.jobs.register('parse_import', async (job) => {
      let validated: { drafts: ImportDrafts; revision: number } | undefined;
      const result = await this.staging.runParseJob(job, {
        onValidated: (state) => {
          validated = state;
        },
      });
      // Upload → parse → map → publish → index, with no manual step.
      // Even when parse was already completed on an earlier attempt (result.skipped is 'ready'/'needs_review'),
      // invoke autoPublish so transient post-parse failures cannot strand an import in limbo.
      if (
        this.config.get<boolean>('knowledge.autoPublish', true) &&
        this.autoMapEnabled &&
        job.ref_id &&
        result.skipped !== 'source_deleted' &&
        result.skipped !== 'published' &&
        result.skipped !== 'superseded' &&
        result.skipped !== 'failed'
      ) {
        return { ...result, autoPublish: await this.publication.autoPublish(job.workspace_id, job.ref_id, validated) };
      }
      return result;
    });
    this.jobs.register('index_generation', (job, ctx) => this.index.runIndexJob(job, ctx.extendLease));
    this.jobs.register('enrich_capabilities', (job, ctx) => this.capabilities.runEnrichCapabilitiesJob(job, ctx.extendLease));
  }
}
