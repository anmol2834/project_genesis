import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { DocumentsModule } from '../../infrastructure/documents/documents.module.js';
import { StorageModule } from '../../infrastructure/storage/storage.module.js';
import { ConversationAttachmentService } from '../conversations/services/conversation-attachment.service.js';
import { KnowledgeCoreModule } from '../knowledge/knowledge-core.module.js';
import { KnowledgeJobsService } from '../knowledge/services/knowledge-jobs.service.js';
import { RfqController } from './controllers/rfq.controller.js';
import { RfqParserService } from './services/rfq-parser.service.js';
import { RfqService } from './services/rfq.service.js';

@Module({
  imports: [KnowledgeCoreModule, StorageModule, DocumentsModule],
  controllers: [RfqController],
  providers: [ConversationAttachmentService, RfqParserService, RfqService],
  exports: [ConversationAttachmentService, RfqParserService, RfqService],
})
export class RfqModule implements OnModuleInit {
  constructor(
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(RfqService) private readonly rfq: RfqService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('process_rfq', (job, ctx) => this.rfq.runProcessRfqJob(job, ctx.extendLease));
  }
}
