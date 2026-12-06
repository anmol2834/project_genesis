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
