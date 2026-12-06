import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { Observable, Subject, takeUntil } from 'rxjs';
import { CacheService } from '../cache/cache.service.js';
import { DIAGNOSTIC_EVENT_CHANNEL_PREFIX } from './queue.constants.js';

export interface JobProgressPayload {
  jobId: string;
  workspaceId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  step?: string;
  traceId?: string;
  result?: Record<string, unknown> | null;
  error?: string | null;
  timestamp: string;
}

@Injectable()
export class JobEventsService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(JobEventsService.name);
  private readonly shutdown$ = new Subject<void>();
  private readonly localBus = new Subject<JobProgressPayload>();

  constructor(@Inject(CacheService) private readonly cache: CacheService) {}

  async publish(payload: JobProgressPayload): Promise<void> {
    this.localBus.next(payload);
    if (!this.cache.isConfigured) {
      return;
    }

    try {
      await this.cache.publish(
        `${DIAGNOSTIC_EVENT_CHANNEL_PREFIX}${payload.jobId}`,
        JSON.stringify(payload),
      );
    } catch (error) {
      this.logger.warn(
        { err: error, jobId: payload.jobId },
        'Failed publishing job progress event to Redis',
      );
    }
  }

  streamJobEvents(
    jobId: string,
    initialSnapshot?: JobProgressPayload,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      if (initialSnapshot) {
        subscriber.next({
          type: initialSnapshot.status,
          data: initialSnapshot,
        });
        if (
          initialSnapshot.status === 'completed' ||
          initialSnapshot.status === 'failed'
        ) {
          subscriber.complete();
          return undefined;
        }
      }

      const localSub = this.localBus
        .pipe(takeUntil(this.shutdown$))
        .subscribe((event) => {
          if (event.jobId !== jobId) return;
          subscriber.next({ type: event.status, data: event });
          if (event.status === 'completed' || event.status === 'failed') {
            subscriber.complete();
          }
        });

      const shutdownSub = this.shutdown$.subscribe(() => {
        subscriber.complete();
      });

      const channel = `${DIAGNOSTIC_EVENT_CHANNEL_PREFIX}${jobId}`;
      const redisSub = this.cache.isConfigured
        ? this.cache.createSubscriber()
        : null;

      if (redisSub) {
        redisSub.on('message', (_chan: string, raw: string) => {
          try {
            const parsed = JSON.parse(raw) as JobProgressPayload;
            subscriber.next({ type: parsed.status, data: parsed });
            if (parsed.status === 'completed' || parsed.status === 'failed') {
              subscriber.complete();
            }
          } catch (error) {
            this.logger.warn({ err: error }, 'Malformed job SSE payload');
          }
        });

        void redisSub.subscribe(channel).catch((error: unknown) => {
          this.logger.warn(
            { err: error, channel },
            'Failed subscribing to Redis job events channel',
          );
        });
      }

      return () => {
        localSub.unsubscribe();
        shutdownSub.unsubscribe();
        if (redisSub) {
          void this.cache.releaseSubscriber(redisSub);
        }
      };
    });
  }

  beforeApplicationShutdown(): void {
    this.shutdown$.next();
    this.shutdown$.complete();
    this.localBus.complete();
  }
}
