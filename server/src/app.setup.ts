import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import fastifyCompress from '@fastify/compress';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import { StandardSchemaValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import {
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
} from './common/constants/injection-tokens.js';
import { parseTrustProxy } from './config/app.config.js';

export function createFastifyAdapter(): FastifyAdapter {
  // Only the configured hops/addresses may set X-Forwarded-* (default: loopback,
  // i.e. the co-located Next.js proxy).
  const parsedTrust = parseTrustProxy(process.env.TRUST_PROXY);
  const trustProxy = (
    typeof parsedTrust === 'string' && parsedTrust.includes(',')
      ? parsedTrust.split(',').map((entry) => entry.trim()).filter(Boolean)
      : parsedTrust
  ) as boolean | string | string[];
  const bodyLimit = Number(process.env.BODY_LIMIT_BYTES ?? 1_048_576);
  const fileSize = Number(process.env.MULTIPART_MAX_FILE_SIZE_BYTES ?? 10_485_760);
  const files = Number(process.env.MULTIPART_MAX_FILES ?? 10);

  return new FastifyAdapter({
    trustProxy,
    bodyLimit,
    routerOptions: {
      ignoreTrailingSlash: true,
    },
    requestIdHeader: REQUEST_ID_HEADER,
    genReqId: (req: IncomingMessage) => {
      const incoming = req.headers[REQUEST_ID_HEADER];
      if (typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)) {
        return incoming;
      }
      return randomUUID();
    },
    multipart: {
      limits: {
        fileSize,
        files,
      },
    },
  });
}

export function buildOpenApiDocument(
  app: NestFastifyApplication,
): OpenAPIObject {
  const configService = app.get(ConfigService);
  const appName = configService.get<string>('app.name', 'proxipilot-api');
  const apiDefaultVersion = configService.get<string>(
    'app.apiDefaultVersion',
    '1',
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle(appName)
    .setDescription('ProxiPilot Multi-Tenant Workspace API (NestJS + Fastify)')
    .setVersion(apiDefaultVersion)
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  document.paths['/docs-json'] = {
    get: {
      summary: 'OpenAPI specification document',
      responses: {
        '200': { description: 'The OpenAPI JSON document' },
      },
    },
  };
  return document;
}

export async function configureApp(app: NestFastifyApplication): Promise<void> {
  const configService = app.get(ConfigService);
  const globalPrefix = configService.get<string>('app.globalPrefix', 'api');
  const apiDefaultVersion = configService.get<string>(
    'app.apiDefaultVersion',
    '1',
  );
  const corsOrigins = configService.get<string[]>('app.corsOrigins', [
    'http://localhost:3000',
  ]);
  const cookieSecret = configService.get<string>('app.cookieSecret');
  const swaggerEnabled = configService.get<boolean>('app.swaggerEnabled', true);

  const fastify = app.getHttpAdapter().getInstance();
  // Raw file bytes for knowledge uploads. Only this content type gets the
  // larger limit (the effective per-file upload limit); JSON keeps BODY_LIMIT_BYTES.
  if (!fastify.hasContentTypeParser('application/octet-stream')) {
    fastify.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: configService.get<number>('storage.uploadMaxBytes', 10_485_760) },
      (_request, body, done) => done(null, body),
    );
  }
  fastify.addHook('onRequest', async (request, reply) => {
    if (typeof request.id === 'string' && request.id.length > 0) {
      reply.header(REQUEST_ID_HEADER, request.id);
    }
  });

  // Authenticated API responses are private and per-user: never let a shared
  // cache (CDN, proxy, browser bfcache heuristics) store or mix them.
  fastify.addHook('onSend', async (request, reply, payload) => {
    const url = request.url ?? '';
    if (url.startsWith(`/${globalPrefix}/`)) {
      if (!reply.hasHeader('cache-control')) {
        reply.header('cache-control', 'no-store');
      }
      const vary = reply.getHeader('vary');
      const existing = typeof vary === 'string' ? vary : '';
      if (!/cookie/i.test(existing)) {
        reply.header('vary', existing ? `${existing}, Cookie` : 'Cookie');
      }
    }
    return payload;
  });

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: swaggerEnabled ? false : undefined,
  });

  await app.register(fastifyCompress, {
    encodings: ['gzip', 'deflate', 'br'],
    threshold: 1024,
  });

  await app.register(fastifyCookie, cookieSecret ? { secret: cookieSecret } : {});

  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });

  if (globalPrefix.length > 0) {
    app.setGlobalPrefix(globalPrefix, {
      exclude: ['health', 'health/knowledge', 'ready', 'docs', 'docs-json'],
    });
  }

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: apiDefaultVersion,
  });

  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();

  if (swaggerEnabled) {
    SwaggerModule.setup('docs', app, () => buildOpenApiDocument(app));
  }
}
