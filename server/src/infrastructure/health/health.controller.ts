import { Controller, Get, Inject, VERSION_NEUTRAL } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorFunction,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator.js';
import { CacheService } from '../cache/cache.service.js';
import { DatabaseService } from '../database/database.service.js';
import { StorageService } from '../storage/storage.service.js';

@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    @Inject(HealthCheckService) private readonly health: HealthCheckService,
    @Inject(HealthIndicatorService)
    private readonly indicators: HealthIndicatorService,
    @Inject(HttpAdapterHost) private readonly httpAdapterHost: HttpAdapterHost,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(CacheService) private readonly cache: CacheService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe' })
  @ApiResponse({
    status: 200,
    description: 'Service process is alive',
    schema: {
      type: 'object',
      required: ['status', 'adapter'],
      properties: {
        status: { type: 'string', enum: ['ok'] },
        adapter: { type: 'string' },
      },
    },
  })
  live() {
    const adapter = this.httpAdapterHost?.httpAdapter?.getType?.() ?? 'fastify';
    return {
      status: 'ok',
      adapter,
    };
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe checking PostgreSQL, Redis, and Storage' })
  @ApiResponse({ status: 200, description: 'All configured dependencies are reachable' })
  @ApiResponse({ status: 503, description: 'One or more dependencies are unavailable' })
  ready() {
    const checks: HealthIndicatorFunction[] = [];

    if (this.database.isConfigured) {
      checks.push(async () =>
        await this.indicators
          .check('database')
          .attempt(async () => {
            await this.database.ping(5000);
          })
          .withTimeout('6s'),
      );
      // Not ready to serve traffic while the schema is behind the code.
      checks.push(async () =>
        await this.indicators
          .check('database_schema')
          .attempt(async () => {
            const status = await this.database.schemaStatus();
            if (status.pending.length > 0) {
              throw new Error(`${status.pending.length} pending migration(s)`);
            }
          })
          .withTimeout('6s'),
      );
    }

    if (this.cache.isConfigured) {
      checks.push(async () =>
        await this.indicators
          .check('redis')
          .attempt(async () => {
            await this.cache.ping(5000);
          })
          .withTimeout('6s'),
      );
    }

    if (this.storage.isConfigured) {
      checks.push(async () =>
        await this.indicators
          .check('storage')
          .attempt(async () => {
            await this.storage.pingBucket(5000);
          })
          .withTimeout('6s'),
      );
    }

    return this.health.check(checks);
  }
}
