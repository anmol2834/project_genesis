import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        throttlers: [
          {
            ttl: configService.get<number>('app.throttleTtlMs', 60_000),
            limit: configService.get<number>('app.throttleLimit', 100),
          },
        ],
        // req.ip honours TRUST_PROXY, so only trusted hops can set the client IP.
        getTracker: (req: Record<string, any>) => {
          const userId = (req.authUser as { userId?: string } | undefined)?.userId;
          return userId ? `user:${userId}` : `ip:${String(req.ip ?? 'unknown')}`;
        },
      }),
    }),
  ],
  // The ThrottlerGuard itself is registered globally in AppModule, after the
  // access-policy guard.
  exports: [ThrottlerModule],
})
export class RateLimitModule {}
