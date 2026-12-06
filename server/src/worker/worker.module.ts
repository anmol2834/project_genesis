import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module.js';
import { AiModule } from '../infrastructure/ai/ai.module.js';
import { CacheModule } from '../infrastructure/cache/cache.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { DocumentsModule } from '../infrastructure/documents/documents.module.js';
import { AppLoggerModule } from '../infrastructure/logger/logger.module.js';
import { PdfModule } from '../infrastructure/pdf/pdf.module.js';
import { OutboxRelayService } from '../infrastructure/queue/outbox/outbox-relay.service.js';
import { QueueModule } from '../infrastructure/queue/queue.module.js';
import { StorageModule } from '../infrastructure/storage/storage.module.js';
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
    QueueModule,
  ],
  providers: [DiagnosticProcessor],
})
export class WorkerModule implements OnModuleInit {
  constructor(
    @Inject(OutboxRelayService)
    private readonly outboxRelay: OutboxRelayService,
  ) {}

  onModuleInit(): void {
    this.outboxRelay.startPolling(1000);
  }
}
