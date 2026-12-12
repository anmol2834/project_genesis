import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AccessPolicyGuard } from './common/guards/access-policy.guard.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { RequestContextInterceptor } from './common/interceptors/request-context.interceptor.js';
import { AppConfigModule } from './config/app-config.module.js';
import { AiModule } from './infrastructure/ai/ai.module.js';
import { CacheModule } from './infrastructure/cache/cache.module.js';
import { DatabaseModule } from './infrastructure/database/database.module.js';
import { DocumentsModule } from './infrastructure/documents/documents.module.js';
import { HealthModule } from './infrastructure/health/health.module.js';
import { AppLoggerModule } from './infrastructure/logger/logger.module.js';
import { MailModule } from './infrastructure/mail/mail.module.js';
import { PdfModule } from './infrastructure/pdf/pdf.module.js';
import { QueueModule } from './infrastructure/queue/queue.module.js';
import { RateLimitModule } from './infrastructure/rate-limit/rate-limit.module.js';
import { RetrievalModule } from './infrastructure/retrieval/retrieval.module.js';
import { StorageModule } from './infrastructure/storage/storage.module.js';
import { ApprovalsModule } from './modules/approvals/approvals.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { ConversationsModule } from './modules/conversations/conversations.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { KnowledgeModule } from './modules/knowledge/knowledge.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { QuotationsModule } from './modules/quotations/quotations.module.js';
import { RfqModule } from './modules/rfq/rfq.module.js';
import { SchedulesModule } from './modules/schedules/schedules.module.js';
import { WorkspacesModule } from './modules/workspaces/workspaces.module.js';
import { ObserveModule } from './observe.js';

@Module({
  imports: [
    ObserveModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const nodeEnv = configService.get<string>('app.nodeEnv', 'development');
        const enabled =
          configService.get<boolean>('observability.observeEnabled', false) &&
          nodeEnv !== 'test';

        return {
          enabled,
          appKey: configService.get<string>('observability.observeAppKey', ''),
          appSecret: configService.get<string>(
            'observability.observeAppSecret',
            '',
          ),
          serviceId: configService.get<string>(
            'observability.observeServiceId',
            'proxipilot-api',
          ),
          shutdownFlushTimeout: nodeEnv === 'test' ? 0 : undefined,
          http: {
            ignore: ['/health', '/ready'],
          },
        };
      },
    }),
    AppConfigModule,
    AppLoggerModule,
    DatabaseModule,
    CacheModule,
    StorageModule,
    DocumentsModule,
    AiModule,
    RetrievalModule,
    PdfModule,
    MailModule,
    IdentityModule,
    WorkspacesModule,
    RateLimitModule,
    HealthModule,
    QueueModule,
    CustomersModule,
    CatalogModule,
    RfqModule,
    PricingModule,
    QuotationsModule,
    ApprovalsModule,
    SchedulesModule,
    ConversationsModule,
    IntegrationsModule,
    BillingModule,
    AuditModule,
    KnowledgeModule,
  ],
  providers: [
    // Global guards run in this order: authorization pipeline, then rate limits
    // (so the throttler can key on the authenticated user).
    { provide: APP_GUARD, useClass: AccessPolicyGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestContextInterceptor,
    },
  ],
})
export class AppModule {}
