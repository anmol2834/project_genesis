import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { StorageService } from '../../infrastructure/storage/storage.service.js';
import {
  AsyncSemaphore,
  BoundedLruCache,
  BulkheadRejectedError,
  CircuitBreaker,
  CircuitOpenError,
  KeyedMutex,
  retryWithJitter,
  SingleflightMap,
} from './resilience.js';

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

describe('Enterprise High-Concurrency Resilience Primitives', () => {
  it('AsyncSemaphore enforces strict concurrency cap and backpressure rejection under burst load', async () => {
    const sem = new AsyncSemaphore(3, 5, 'test-bulkhead');
    let current = 0;
    let peak = 0;

    const tasks = Array.from({ length: 12 }, (_, idx) =>
      sem.run(async () => {
        current += 1;
        peak = Math.max(peak, current);
        await sleep(35);
        current -= 1;
        return idx;
      }),
    );

    const results = await Promise.allSettled(tasks);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // 3 active + 5 queued = 8 succeed; 4 overflow callers fail fast with BulkheadRejectedError
    expect(peak).toBeLessThanOrEqual(3);
    expect(fulfilled).toHaveLength(8);
    expect(rejected).toHaveLength(4);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(BulkheadRejectedError);
    }
    expect(sem.metrics.active).toBe(0);
    expect(sem.metrics.queued).toBe(0);
  });

  it('AsyncSemaphore honors waiter timeoutMs and AbortSignal without leaking slots', async () => {
    const sem = new AsyncSemaphore(1, 10, 'timeout-bulkhead');
    const holder = sem.run(() => sleep(120));

    const ac = new AbortController();
    const abortedWait = sem.run(async () => 'never', { signal: ac.signal });
    const timedOutWait = sem.run(async () => 'never', { timeoutMs: 25 });

    ac.abort();

    await expect(abortedWait).rejects.toBeInstanceOf(BulkheadRejectedError);
    await expect(timedOutWait).rejects.toBeInstanceOf(BulkheadRejectedError);
    await holder;

    // After cancellations & holder finish, semaphore must be completely healthy
    const ok = await sem.run(async () => 'recovered');
    expect(ok).toBe('recovered');
    expect(sem.metrics).toEqual({ active: 0, queued: 0, maxConcurrent: 1, maxQueued: 10 });
  });

  it('CircuitBreaker trips open on consecutive failures and recovers after cooldown probe', async () => {
    const cb = new CircuitBreaker('openai-test', {
      failureThreshold: 3,
      cooldownMs: 40,
      maxHalfOpenProbes: 1,
    });

    cb.recordFailure();
    cb.recordFailure();
    expect(cb.currentState).toBe('closed');

    cb.recordFailure();
    expect(cb.currentState).toBe('open');
    expect(() => cb.beforeRequest()).toThrow(CircuitOpenError);

    await sleep(50);
    expect(cb.currentState).toBe('half_open');

    // First half-open probe allowed; second concurrent probe rejected
    expect(() => cb.beforeRequest()).not.toThrow();
    expect(() => cb.beforeRequest()).toThrow(CircuitOpenError);

    // Probe succeeds -> circuit closes
    cb.recordSuccess();
    expect(cb.currentState).toBe('closed');
    expect(() => cb.beforeRequest()).not.toThrow();
  });

  it('SingleflightMap coalesces 200 concurrent callers into exactly 1 upstream call (thundering herd)', async () => {
    const sf = new SingleflightMap<{ value: string }>();
    let upstreamCalls = 0;

    const results = await Promise.all(
      Array.from({ length: 200 }, () =>
        sf.run('ws-profile:tenant-1', async () => {
          upstreamCalls += 1;
          await sleep(25);
          return { value: 'shared-profile' };
        }),
      ),
    );

    expect(upstreamCalls).toBe(1);
    expect(results).toHaveLength(200);
    expect(results.every((r) => r.value === 'shared-profile')).toBe(true);
    expect(sf.size).toBe(0);
  });

  it('BoundedLruCache caps memory at maxEntries with LRU refresh and TTL expiration', async () => {
    const cache = new BoundedLruCache<number>(3, 60_000);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    // Touch 'a' so 'b' becomes least-recently-used
    expect(cache.get('a')).toBe(1);

    cache.set('d', 4);
    expect(cache.size).toBe(3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.get('d')).toBe(4);

    // Per-entry TTL expiration
    cache.set('short', 99, 25);
    expect(cache.get('short')).toBe(99);
    await sleep(35);
    expect(cache.get('short')).toBeUndefined();
  });

  it('KeyedMutex serializes 50 concurrent updates on the same thread while keeping distinct threads parallel', async () => {
    const mutex = new KeyedMutex();
    let sharedCounter = 0;

    // 50 read-modify-write races on the SAME thread key: without mutex, counter would be 1!
    await Promise.all(
      Array.from({ length: 50 }, () =>
        mutex.runExclusive('thread:same', async () => {
          const snapshot = sharedCounter;
          await sleep(1);
          sharedCounter = snapshot + 1;
        }),
      ),
    );
    expect(sharedCounter).toBe(50);
    expect(mutex.activeKeys).toBe(0);

    // Distinct keys must execute in parallel (5 keys x 40ms should finish well under 150ms)
    const t0 = Date.now();
    await Promise.all(
      ['t1', 't2', 't3', 't4', 't5'].map((k) =>
        mutex.runExclusive(k, () => sleep(40)),
      ),
    );
    expect(Date.now() - t0).toBeLessThan(150);
    expect(mutex.activeKeys).toBe(0);
  });

  it('retryWithJitter retries transient 429 honoring Retry-After and stops immediately on non-retryable 400', async () => {
    let attempts = 0;
    const delays: number[] = [];

    const result = await retryWithJitter(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          const err = Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 20 });
          throw err;
        }
        return 'ok';
      },
      {
        maxAttempts: 4,
        baseDelayMs: 5,
        maxDelayMs: 100,
        shouldRetry: (err) => (err as { status?: number })?.status === 429,
        extractRetryAfterMs: (err) => (err as { retryAfterMs?: number })?.retryAfterMs ?? null,
        onRetry: ({ delayMs }) => delays.push(delayMs),
      },
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(3);
    expect(delays).toHaveLength(2);
    expect(delays.every((d) => d >= 20)).toBe(true);

    // Non-retryable 400 must fail on attempt 1
    let badReqAttempts = 0;
    await expect(
      retryWithJitter(
        async () => {
          badReqAttempts += 1;
          throw Object.assign(new Error('bad request'), { status: 400 });
        },
        {
          maxAttempts: 4,
          baseDelayMs: 5,
          maxDelayMs: 100,
          shouldRetry: (err) => (err as { status?: number })?.status === 429,
        },
      ),
    ).rejects.toThrow('bad request');
    expect(badReqAttempts).toBe(1);
  });

  it('StorageService filesystem putObject performs atomic writes with zero torn reads under 40 concurrent writers', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'proxipilot-storage-atomic-'));
    try {
      const mockConfig = {
        get: (key: string, defaultVal?: unknown) => {
          if (key === 'storage.driver') return 'filesystem';
          if (key === 'storage.filesystemRoot') return tempRoot;
          if (key === 'storage.bucket') return 'test-bucket';
          return defaultVal;
        },
      } as unknown as ConfigService;

      const storage = new StorageService(mockConfig);
      const objectKey = 'workspaces/ws-load/quotes/QT-ATOMIC.json';

      const payloads = Array.from({ length: 40 }, (_, i) =>
        JSON.stringify({ revision: i, padding: 'X'.repeat(4096) }),
      );

      // Fire 40 concurrent writes + interleaved reads on the exact same key
      await Promise.all(
        payloads.map(async (body, idx) => {
          await storage.putObject(objectKey, Buffer.from(body, 'utf8'), 'application/json');
          if (idx % 4 === 0) {
            const read = await storage.getObjectBuffer(objectKey);
            const parsed = JSON.parse(read.toString('utf8')) as { revision: number; padding: string };
            expect(parsed.padding).toHaveLength(4096);
          }
        }),
      );

      const finalBuf = await storage.getObjectBuffer(objectKey);
      const finalParsed = JSON.parse(finalBuf.toString('utf8')) as { revision: number; padding: string };
      expect(typeof finalParsed.revision).toBe('number');
      expect(finalParsed.padding).toHaveLength(4096);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
