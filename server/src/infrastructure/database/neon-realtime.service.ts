import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createRealtime,
  type RealtimeDirectServer,
  type RealtimeServer,
} from '@neon/realtime/server';
import { drizzleAdapter } from '@neon/realtime-drizzle';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from './database.service.js';
import { realtimeJobFeed, realtimeWorkspaceMembers } from './schema/core.schema.js';

function parseDbName(databaseUrl?: string): string {
  if (!databaseUrl) return 'neondb';
  try {
    const pathname = new URL(databaseUrl).pathname.replace(/^\//, '');
    return pathname || 'neondb';
  } catch {
    return 'neondb';
  }
}

@Injectable()
export class NeonRealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(NeonRealtimeService.name);
  private client:
    | RealtimeServer<any>
    | RealtimeDirectServer<any>
    | null = null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  get isConfigured(): boolean {
    const secret = this.configService.get<string>('database.neonRealtimeSecret');
    const url = this.configService.get<string>('database.neonRealtimeUrl');
    return Boolean(secret && secret.trim().length > 0 && url && url.trim().length > 0);
  }

  private getServer(): RealtimeServer<any> | RealtimeDirectServer<any> {
    if (this.client) {
      return this.client;
    }

    const secret = this.configService.get<string>('database.neonRealtimeSecret');
    const url = this.configService.get<string>('database.neonRealtimeUrl');
    const dbUrl = this.configService.get<string>('database.url');
    const nodeEnv = this.configService.get<string>('app.nodeEnv', 'development');

    if (!secret) {
      throw new Error('NEON_REALTIME_SECRET is not configured');
    }

    const dbName = parseDbName(dbUrl);
    this.client = url
      ? createRealtime({
          secret,
          url,
          db: dbName,
          adapter: drizzleAdapter(),
          debugMode: nodeEnv === 'development',
        })
      : createRealtime({
          secret,
          db: dbName,
          adapter: drizzleAdapter(),
          debugMode: nodeEnv === 'development',
        });

    return this.client;
  }

  /**
   * The sealed query joins the trigger-maintained access projection, so the
   * live result empties as soon as the user's membership is removed.
   */
  async sealWorkspaceFeed(workspaceId: string, userId: string) {
    const db = this.database.getDb();
    const query = db
      .select({
        id: realtimeJobFeed.id,
        workspaceId: sql<string>`${realtimeJobFeed.workspaceId}`.as(
          'workspaceId',
        ),
        jobId: sql<string>`${realtimeJobFeed.jobId}`.as('jobId'),
        status: realtimeJobFeed.status,
        summary: realtimeJobFeed.summary,
        updatedAt: sql<Date>`${realtimeJobFeed.updatedAt}`.as('updatedAt'),
      })
      .from(realtimeJobFeed)
      .innerJoin(
        realtimeWorkspaceMembers,
        eq(realtimeWorkspaceMembers.workspaceId, realtimeJobFeed.workspaceId),
      )
      .where(
        and(
          eq(realtimeJobFeed.workspaceId, workspaceId),
          eq(realtimeWorkspaceMembers.userId, userId),
        ),
      )
      .orderBy(desc(realtimeJobFeed.updatedAt))
      .limit(50);

    return this.getServer().seal({ query });
  }

  onModuleDestroy(): void {
    if (this.client && 'close' in this.client && typeof this.client.close === 'function') {
      try {
        this.client.close();
      } catch (error) {
        this.logger.warn({ err: error }, 'Error closing Neon Realtime server client');
      }
      this.client = null;
    }
  }
}
