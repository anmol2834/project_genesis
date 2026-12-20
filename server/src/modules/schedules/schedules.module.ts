import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { SchedulesController } from './controllers/schedules.controller.js';
import { ScheduleChatOrchestrator } from './services/schedule-chat-orchestrator.js';
import { SchedulesService } from './services/schedules.service.js';
import { SchedulesWorkerService } from './services/schedules-worker.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [SchedulesController],
  providers: [SchedulesService, SchedulesWorkerService, ScheduleChatOrchestrator],
  exports: [SchedulesService, SchedulesWorkerService, ScheduleChatOrchestrator],
})
export class SchedulesModule implements OnModuleInit {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(SchedulesWorkerService) private readonly worker: SchedulesWorkerService,
  ) {}

  onModuleInit(): void {
    // When running in single-process / dev mode (KNOWLEDGE_WORKER_IN_API=true),
    // also run the lightweight reminder delivery loop so in-app reminders fire cleanly.
    const nodeEnv = this.config.get<string>('app.nodeEnv', 'development');
    const inApi = this.config.get<boolean>('knowledge.workerInApi', false);
    if (nodeEnv !== 'test' && inApi) {
      this.worker.start(2_000);
    }
  }
}
