import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { RetrievalService } from './retrieval.service.js';

@Module({
  imports: [AiModule],
  providers: [RetrievalService],
  exports: [RetrievalService],
})
export class RetrievalModule {}
