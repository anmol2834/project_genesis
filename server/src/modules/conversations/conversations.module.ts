import { Module } from '@nestjs/common';
import { AiModule } from '../../infrastructure/ai/ai.module.js';
import { StorageModule } from '../../infrastructure/storage/storage.module.js';
import { KnowledgeCoreModule } from '../knowledge/knowledge-core.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { QuotationsModule } from '../quotations/quotations.module.js';
import { RfqModule } from '../rfq/rfq.module.js';
import { SchedulesModule } from '../schedules/schedules.module.js';
import { ChannelAdapterService } from './channels/channel-adapter.js';
import { ConversationsController } from './controllers/conversations.controller.js';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import { ConversationService } from './services/conversation.service.js';
import { RequestParserService } from './services/request-parser.service.js';
import { ResultSessionService } from './services/result-session.service.js';
import { WorkingContextService } from './services/working-context.service.js';

@Module({
  imports: [AiModule, StorageModule, KnowledgeCoreModule, PricingModule, QuotationsModule, RfqModule, SchedulesModule],
  controllers: [ConversationsController],
  providers: [
    RequestParserService,
    ClaimVerifierService,
    AnswerRendererService,
    ResultSessionService,
    WorkingContextService,
    ConversationWorkflowService,
    ConversationService,
    ChannelAdapterService,
  ],
  exports: [
    ConversationService,
    ResultSessionService,
    WorkingContextService,
    ConversationWorkflowService,
    ChannelAdapterService,
  ],
})
export class ConversationsModule {}
