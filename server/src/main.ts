import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { configureApp, createFastifyAdapter } from './app.setup.js';
import { installDnsFallback } from './infrastructure/network/dns-fallback.js';
import {
  initTelemetry,
  shutdownTelemetry,
} from './infrastructure/telemetry/telemetry.js';
import { ObserveInstrument } from './observe.js';

const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

installDnsFallback();
initTelemetry(process.env.OTEL_SERVICE_NAME || 'proxipilot-api');

async function bootstrap(): Promise<void> {
  const adapter = createFastifyAdapter();
  if (!(adapter instanceof FastifyAdapter)) {
    throw new Error('Expected FastifyAdapter instance at bootstrap');
  }

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    {
      rawBody: true,
      bufferLogs: true,
      instrument: ObserveInstrument,
    },
  );

  if (app.getHttpAdapter().getType() !== 'fastify') {
    throw new Error(
      `Expected fastify HTTP adapter, got ${app.getHttpAdapter().getType()}`,
    );
  }

  app.useLogger(app.get(Logger));
  await configureApp(app);

  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // Guard against slow-loris / hung uploads starving sockets under 10k concurrent connections
  server.requestTimeout = 90_000;
  server.maxRequestsPerSocket = 1_000;

  const handleShutdown = () => {
    void app
      .close()
      .then(() => shutdownTelemetry())
      .finally(() => process.exit(0));
  };
  process.once('SIGTERM', handleShutdown);
  process.once('SIGINT', handleShutdown);

  const configService = app.get(ConfigService);
  const host = configService.get<string>('app.host', '0.0.0.0');
  const port = configService.get<number>('app.port', 4000);

  await app.listen(port, host);
}

await bootstrap();
