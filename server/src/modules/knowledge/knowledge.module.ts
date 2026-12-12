import { Inject, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KnowledgeController } from './controllers/knowledge.controller.js';
import { KnowledgeCoreModule } from './knowledge-core.module.js';
import { KnowledgeJobsService } from './services/knowledge-jobs.service.js';

/**
 * HTTP surface for the Knowledge Center. With KNOWLEDGE_WORKER_IN_API=true
 * (default outside production/test) the API process also runs the job
 * worker, so `npm run start:dev` processes uploads end to end; production
 * runs it in `src/worker.ts` instead.
 */
@Module({
  imports: [KnowledgeCoreModule],
  controllers: [KnowledgeController],
})
export class KnowledgeModule implements OnApplicationBootstrap {
  constructor(
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.get<boolean>('knowledge.workerInApi', false)) this.jobs.start(1_000);
  }
}
