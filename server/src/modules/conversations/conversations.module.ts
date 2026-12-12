import { Module } from '@nestjs/common';
import { AiModule } from '../../infrastructure/ai/ai.module.js';
import { KnowledgeCoreModule } from '../knowledge/knowledge-core.module.js';
import { RfqModule } from '../rfq/rfq.module.js';
import { ChannelAdapterService } from './channels/channel-adapter.js';
import { ConversationsController } from './controllers/conversations.controller.js';
import { AnswerRendererService } from './services/answer-renderer.service.js';
import { ClaimVerifierService } from './services/claim-verifier.service.js';
import { ConversationService } from './services/conversation.service.js';
import { RequestParserService } from './services/request-parser.service.js';

@Module({
  imports: [AiModule, KnowledgeCoreModule, RfqModule],
  controllers: [ConversationsController],
  providers: [
    RequestParserService,
    ClaimVerifierService,
    AnswerRendererService,
    ConversationService,
    ChannelAdapterService,
  ],
  exports: [
    RequestParserService,
    ClaimVerifierService,
    AnswerRendererService,
    ConversationService,
    ChannelAdapterService,
  ],
})
export class ConversationsModule {}
