import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { aiConfig } from './ai.config.js';
import { appConfig } from './app.config.js';
import { authConfig } from './auth.config.js';
import { databaseConfig } from './database.config.js';
import { envSchema } from './env.schema.js';
import { knowledgeConfig } from './knowledge.config.js';
import { mailConfig } from './mail.config.js';
import { observabilityConfig } from './observability.config.js';
import { redisConfig } from './redis.config.js';
import { storageConfig } from './storage.config.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      expandVariables: true,
      validationSchema: envSchema,
      load: [
        appConfig,
        databaseConfig,
        redisConfig,
        storageConfig,
        authConfig,
        aiConfig,
        mailConfig,
        observabilityConfig,
        knowledgeConfig,
      ],
    }),
  ],
})
export class AppConfigModule {}
