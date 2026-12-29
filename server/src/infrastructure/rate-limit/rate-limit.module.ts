import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import { BoundedLruCache } from '../../common/utils/resilience.js';
import { CacheService } from '../cache/cache.service.js';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * Horizontally scalable Redis-backed rate-limiter storage (atomic Lua INCR + PEXPIRE).
 * Guarantees shared rate limits across N API instances with O(1) memory, and degrades
 * gracefully to a strictly bounded LRU cache (never leaking memory under 10k-IP bursts)
 * when Redis is unavailable or unconfigured.
 */
class HybridRedisThrottlerStorage implements ThrottlerStorage {
  private readonly fallback = new BoundedLruCache<{ hits: number; expiresAt: number }>(25_000, 60_000);
  private readonly luaScript = `
    local hits = redis.call("INCR", KEYS[1])
    if hits == 1 then
      redis.call("PEXPIRE", KEYS[1], ARGV[1])
    end
    local pttl = redis.call("PTTL", KEYS[1])
    if pttl < 0 then
      redis.call("PEXPIRE", KEYS[1], ARGV[1])
      pttl = tonumber(ARGV[1])
    end
    return {hits, pttl}
  `;

  constructor(private readonly cache: CacheService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const namespaced = `rl:${throttlerName}:${key}`;
    if (this.cache.isConfigured) {
      try {
        const res = (await this.cache.getClient().eval(this.luaScript, 1, namespaced, String(ttl))) as [number, number];
        const totalHits = Number(res?.[0] ?? 1);
        const pttl = Math.max(0, Number(res?.[1] ?? ttl));
        const isBlocked = totalHits > limit;
        return {
          totalHits,
          timeToExpire: Math.ceil(pttl / 1000),
          isBlocked,
          timeToBlockExpire: isBlocked ? Math.ceil((blockDuration > 0 ? blockDuration : pttl) / 1000) : 0,
        };
      } catch {
        // Fall through cleanly to bounded in-memory LRU if Redis blips
      }
    }

    const now = Date.now();
    const existing = this.fallback.get(namespaced);
    const record =
      existing && existing.expiresAt > now
        ? { hits: existing.hits + 1, expiresAt: existing.expiresAt }
        : { hits: 1, expiresAt: now + ttl };
    this.fallback.set(namespaced, record, Math.max(100, record.expiresAt - now));
    const remMs = Math.max(0, record.expiresAt - now);
    const isBlocked = record.hits > limit;
    return {
      totalHits: record.hits,
      timeToExpire: Math.ceil(remMs / 1000),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil((blockDuration > 0 ? blockDuration : remMs) / 1000) : 0,
    };
  }
}

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, CacheService],
      useFactory: (configService: ConfigService, cache: CacheService) => ({
        storage: new HybridRedisThrottlerStorage(cache),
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
