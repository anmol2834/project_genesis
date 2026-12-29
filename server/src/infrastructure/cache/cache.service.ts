import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis, type RedisOptions } from 'ioredis';

export function buildRedisOptions(redisUrl: string, forBullMq = false): RedisOptions {
  const parsed = new URL(redisUrl);
  const dbText = parsed.pathname.replace(/^\//, '');
  const db = dbText ? Number(dbText) : 0;

  return {
    host: parsed.hostname || 'localhost',
    port: parsed.port ? Number(parsed.port) : 6379,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    db: Number.isFinite(db) ? db : 0,
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    lazyConnect: true,
    connectTimeout: 5_000,
    ...(forBullMq ? {} : { commandTimeout: 3_000 }),
    keepAlive: 15_000,
    maxRetriesPerRequest: forBullMq ? null : 2,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 250, 3_000),
  };
}

@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly logger = new Logger(CacheService.name);
  private client: Redis | null = null;
  private subscribers = new Set<Redis>();

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  get isConfigured(): boolean {
    const url = this.configService.get<string>('redis.url');
    return typeof url === 'string' && url.trim().length > 0;
  }

  getClient(): Redis {
    if (this.client) {
      return this.client;
    }

    const redisUrl = this.configService.get<string>('redis.url');
    if (!redisUrl) {
      throw new Error('REDIS_URL is not configured');
    }

    const client = new Redis(buildRedisOptions(redisUrl, false));
    client.on('error', (error: Error) => {
      this.logger.warn({ err: error }, 'Redis cache client error');
    });
    this.client = client;
    return client;
  }

  createSubscriber(): Redis {
    const redisUrl = this.configService.get<string>('redis.url');
    if (!redisUrl) {
      throw new Error('REDIS_URL is not configured');
    }
    const sub = new Redis(buildRedisOptions(redisUrl, false));
    sub.on('error', (error: Error) => {
      this.logger.warn({ err: error }, 'Redis subscriber error');
    });
    this.subscribers.add(sub);
    return sub;
  }

  async releaseSubscriber(sub: Redis): Promise<void> {
    this.subscribers.delete(sub);
    try {
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  }

  async publish(channel: string, message: string): Promise<void> {
    if (!this.isConfigured) return;
    const client = this.getClient();
    await client.publish(channel, message);
  }

  /** Safe JSON read from Redis (never throws on cache miss or transient Redis outage). */
  async getJson<T>(key: string): Promise<T | null> {
    if (!this.isConfigured) return null;
    try {
      const raw = await this.getClient().get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  /** Safe JSON write with strict TTL (never fails the caller if Redis is degraded). */
  async setJson(key: string, value: unknown, ttlMs: number): Promise<void> {
    if (!this.isConfigured || ttlMs <= 0) return;
    try {
      await this.getClient().set(key, JSON.stringify(value), 'PX', Math.max(100, Math.round(ttlMs)));
    } catch {
      // Cache write failure must never fail a user request
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (!this.isConfigured || keys.length === 0) return;
    try {
      await this.getClient().del(...keys);
    } catch {
      // Best-effort cache invalidation
    }
  }

  /**
   * Acquires a short-lived distributed lock in Redis (SET NX PX) to prevent cross-instance
   * race conditions on the same conversation thread or quotation review.
   * Returns a release function when acquired, or `null` if locked or Redis unavailable.
   */
  async acquireLock(
    lockKey: string,
    ttlMs = 15_000,
    waitTimeoutMs = 4_000,
  ): Promise<(() => Promise<void>) | null> {
    if (!this.isConfigured) return null;
    const token = randomUUID();
    const deadline = Date.now() + waitTimeoutMs;
    const client = this.getClient();

    while (true) {
      try {
        const res = await client.set(lockKey, token, 'PX', ttlMs, 'NX');
        if (res === 'OK') {
          let released = false;
          return async () => {
            if (released) return;
            released = true;
            // Atomic compare-and-delete Lua script so we NEVER release someone else's lock
            try {
              await client.eval(
                `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
                1,
                lockKey,
                token,
              );
            } catch {
              // Lock will auto-expire via TTL
            }
          };
        }
      } catch {
        // Degrade cleanly to in-process mutex if Redis is unreachable
        return null;
      }

      if (Date.now() >= deadline) {
        return null;
      }
      await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 40)));
    }
  }

  async ping(timeoutMs = 1500): Promise<void> {
    const client = this.getClient();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        client.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Redis ping timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const sub of this.subscribers) {
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    }
    this.subscribers.clear();

    if (this.client) {
      const active = this.client;
      this.client = null;
      try {
        await active.quit();
      } catch {
        active.disconnect();
      }
    }
  }
}
