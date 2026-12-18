import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { AiModule } from '../ai/ai.module.js';
import { KnowledgeCoreModule } from '../../modules/knowledge/knowledge-core.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 2000 }), AiModule, KnowledgeCoreModule],
  controllers: [HealthController],
})
export class HealthModule {}
