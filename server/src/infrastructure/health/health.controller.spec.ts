import { TerminusModule } from '@nestjs/terminus';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheService } from '../cache/cache.service.js';
import { DatabaseService } from '../database/database.service.js';
import { StorageService } from '../storage/storage.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const databaseMock = {
    isConfigured: true,
    ping: vi.fn(),
    schemaStatus: vi.fn(),
  };
  const cacheMock = {
    isConfigured: true,
    ping: vi.fn(),
  };
  const storageMock = {
    isConfigured: true,
    pingBucket: vi.fn(),
  };
  const httpAdapterHostMock = {
    httpAdapter: {
      getType: () => 'fastify',
    },
  };

  let controller: HealthController;

  beforeEach(async () => {
    vi.resetAllMocks();
    databaseMock.ping.mockResolvedValue(undefined);
    databaseMock.schemaStatus.mockResolvedValue({ pending: [], appliedCount: 3, expectedCount: 3 });
    cacheMock.ping.mockResolvedValue(undefined);
    storageMock.pingBucket.mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        { provide: HttpAdapterHost, useValue: httpAdapterHostMock },
        { provide: DatabaseService, useValue: databaseMock },
        { provide: CacheService, useValue: cacheMock },
        { provide: StorageService, useValue: storageMock },
      ],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('returns liveness payload reporting Fastify adapter', () => {
    expect(controller.live()).toEqual({ status: 'ok', adapter: 'fastify' });
  });

  it('returns ok when database, redis, and storage probes succeed', async () => {
    const result = await controller.ready();
    expect(result.status).toBe('ok');
    expect(result.info).toHaveProperty('database.status', 'up');
    expect(result.info).toHaveProperty('database_schema.status', 'up');
    expect(result.info).toHaveProperty('redis.status', 'up');
    expect(result.info).toHaveProperty('storage.status', 'up');
  });

  it('throws 503 ServiceUnavailableException when a dependency fails', async () => {
    cacheMock.ping.mockRejectedValue(new Error('Redis connection refused'));
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });

  it('is not ready while database migrations are pending', async () => {
    databaseMock.schemaStatus.mockResolvedValue({ pending: ['0002_identity_authz'], appliedCount: 2, expectedCount: 3 });
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });
});
