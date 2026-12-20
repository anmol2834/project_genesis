import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module.js';
import { AiModule } from '../infrastructure/ai/ai.module.js';
import { CacheModule } from '../infrastructure/cache/cache.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { DocumentsModule } from '../infrastructure/documents/documents.module.js';
import { AppLoggerModule } from '../infrastructure/logger/logger.module.js';
import { MailModule } from '../infrastructure/mail/mail.module.js';
import { PdfModule } from '../infrastructure/pdf/pdf.module.js';
import { OutboxRelayService } from '../infrastructure/queue/outbox/outbox-relay.service.js';
import { QueueModule } from '../infrastructure/queue/queue.module.js';
import { StorageModule } from '../infrastructure/storage/storage.module.js';
import { KnowledgeCoreModule } from '../modules/knowledge/knowledge-core.module.js';
import { KnowledgeJobsService } from '../modules/knowledge/services/knowledge-jobs.service.js';
import { RfqModule } from '../modules/rfq/rfq.module.js';
import { SchedulesModule } from '../modules/schedules/schedules.module.js';
import { SchedulesWorkerService } from '../modules/schedules/services/schedules-worker.service.js';
import { DiagnosticProcessor } from './diagnostic.processor.js';

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    DatabaseModule,
    CacheModule,
    StorageModule,
    DocumentsModule,
    AiModule,
    PdfModule,
    MailModule,
    QueueModule,
    KnowledgeCoreModule,
    RfqModule,
    SchedulesModule,
  ],
  providers: [DiagnosticProcessor],
})
export class WorkerModule implements OnModuleInit {
  constructor(
    @Inject(OutboxRelayService)
    private readonly outboxRelay: OutboxRelayService,
    @Inject(KnowledgeJobsService)
    private readonly knowledgeJobs: KnowledgeJobsService,
    @Inject(SchedulesWorkerService)
    private readonly schedulesWorker: SchedulesWorkerService,
  ) {}

  onModuleInit(): void {
    this.outboxRelay.startPolling(1000);
    // Knowledge parsing + embedding jobs (DB-backed outbox, SKIP LOCKED leases).
    this.knowledgeJobs.start(1000);
    // Dedicated schedule reminder delivery & recurring horizon worker (isolated from ingestion/diagnostics).
    this.schedulesWorker.start(2000);
  }
}
