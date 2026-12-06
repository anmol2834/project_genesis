import { ConfigModule } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp, createFastifyAdapter } from '../src/app.setup.js';
import { CacheService } from '../src/infrastructure/cache/cache.service.js';
import { DatabaseService } from '../src/infrastructure/database/database.service.js';
import { StorageService } from '../src/infrastructure/storage/storage.service.js';

describe('Enterprise Server Foundation (Fastify e2e)', () => {
  let app: NestFastifyApplication;
  let adapter: FastifyAdapter;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.OBSERVE_ENABLED = 'false';
    process.env.OIDC_ENABLED = 'false';

    adapter = createFastifyAdapter();
    expect(adapter).toBeInstanceOf(FastifyAdapter);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        isConfigured: true,
        ping: async () => undefined,
        schemaStatus: async () => ({ pending: [], appliedCount: 3, expectedCount: 3 }),
        withTenant: async () => undefined,
      })
      .overrideProvider(CacheService)
      .useValue({
        isConfigured: true,
        ping: async () => undefined,
        publish: async () => undefined,
      })
      .overrideProvider(StorageService)
      .useValue({
        isConfigured: true,
        pingBucket: async () => undefined,
      })
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(adapter, {
      rawBody: true,
    });

    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('proves FastifyAdapter is active on GET /health liveness', async () => {
    expect(app.getHttpAdapter().getType()).toBe('fastify');

    const response = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(response.json()).toEqual({ status: 'ok', adapter: 'fastify' });
  });

  it('serves GET /ready when dependencies are healthy', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/ready',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok' });
  });

  it('serves GET /docs-json OpenAPI document listing API paths', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/docs-json',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      openapi?: string;
      paths?: Record<string, unknown>;
    };
    expect(body.openapi).toBeTruthy();
    expect(body.paths).toHaveProperty('/docs-json');
    expect(body.paths).toHaveProperty('/health');
  });

  it('denies protected workspace routes with 401 when OIDC is disabled and session is absent', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/workspaces/11111111-1111-4111-8111-111111111111/diagnostics/jobs',
      payload: { idempotencyKey: 'k1', label: 'smoke' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('returns 503 on GET /auth/login when OIDC is disabled', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/login',
    });

    expect(response.statusCode).toBe(503);
  });

  it('returns 503 on GET /ready when a dependency is unreachable', async () => {
    const failingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
        }),
        AppModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        isConfigured: true,
        schemaStatus: async () => ({ pending: [], appliedCount: 3, expectedCount: 3 }),
        ping: async () => {
          throw new Error('PostgreSQL unreachable');
        },
      })
      .overrideProvider(CacheService)
      .useValue({
        isConfigured: true,
        ping: async () => undefined,
      })
      .overrideProvider(StorageService)
      .useValue({
        isConfigured: true,
        pingBucket: async () => undefined,
      })
      .compile();

    const failingApp =
      failingModule.createNestApplication<NestFastifyApplication>(
        createFastifyAdapter(),
      );
    await configureApp(failingApp);
    await failingApp.init();
    await failingApp.getHttpAdapter().getInstance().ready();

    try {
      const response = await failingApp.inject({
        method: 'GET',
        url: '/ready',
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ statusCode: 503 });
    } finally {
      await failingApp.close();
    }
  });
});
