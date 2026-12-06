import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../app.module.js';
import {
  buildOpenApiDocument,
  configureApp,
  createFastifyAdapter,
} from '../app.setup.js';

async function exportOpenApi(): Promise<void> {
  process.env.NODE_ENV = process.env.NODE_ENV || 'test';
  process.env.OBSERVE_ENABLED = 'false';

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    createFastifyAdapter(),
    { logger: false },
  );

  await configureApp(app);
  const document = buildOpenApiDocument(app);
  const outputPath = resolve(process.cwd(), 'openapi.json');
  writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  await app.close();
  console.log(`Exported OpenAPI specification to ${outputPath}`);
}

await exportOpenApi();
