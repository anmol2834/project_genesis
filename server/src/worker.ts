import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { installDnsFallback } from './infrastructure/network/dns-fallback.js';
import {
  initTelemetry,
  shutdownTelemetry,
} from './infrastructure/telemetry/telemetry.js';
import { WorkerModule } from './worker/worker.module.js';

const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

installDnsFallback();
initTelemetry(process.env.WORKER_OTEL_SERVICE_NAME || 'proxipilot-worker');

async function bootstrapWorker(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  const handleShutdown = () => {
    void app
      .close()
      .then(() => shutdownTelemetry())
      .finally(() => process.exit(0));
  };

  process.once('SIGTERM', handleShutdown);
  process.once('SIGINT', handleShutdown);
}

await bootstrapWorker();
