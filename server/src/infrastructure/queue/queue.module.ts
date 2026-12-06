import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';
import { IdentityModule } from '../../modules/identity/identity.module.js';
import { WorkspacesModule } from '../../modules/workspaces/workspaces.module.js';
import { DiagnosticJobsService } from './diagnostic-jobs.service.js';
import { DiagnosticsController } from './diagnostics.controller.js';
import { JobEventsService } from './job-events.service.js';
import { OutboxRelayService } from './outbox/outbox-relay.service.js';
import { DIAGNOSTIC_QUEUE } from './queue.constants.js';

function buildBullConnectionOptions(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const dbText = parsed.pathname.replace(/^\//, '');
  const db = dbText ? Number(dbText) : 0;

  return {
    host: parsed.hostname || 'localhost',
    port: parsed.port ? Number(parsed.port) : 6379,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    db: Number.isFinite(db) ? db : 0,
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    lazyConnect: true,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 250, 3_000),
  };
}

@Module({
  imports: [
    IdentityModule,
    WorkspacesModule,
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const redisUrl =
          configService.get<string>('redis.url') ||
          'redis://:local_redis_password@localhost:6379/0';
        const prefix = configService.get<string>(
          'redis.queuePrefix',
          'proxipilot-dev',
        );

        return {
          connection: buildBullConnectionOptions(redisUrl),
          prefix,
        };
      },
    }),
    BullModule.registerQueue({ name: DIAGNOSTIC_QUEUE }),
  ],
  controllers: [DiagnosticsController],
  providers: [JobEventsService, OutboxRelayService, DiagnosticJobsService],
  exports: [BullModule, JobEventsService, OutboxRelayService, DiagnosticJobsService],
})
export class QueueModule {}
