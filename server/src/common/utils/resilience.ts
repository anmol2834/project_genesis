/**
 * Enterprise high-concurrency resilience primitives (zero external dependencies).
 *
 * Designed for 10,000+ concurrent users across API & worker processes:
 *  - AsyncSemaphore: bounded concurrency bulkhead with max-queue backpressure,
 *    waiter timeout, and AbortSignal cancellation (prevents OOM & socket storms).
 *  - CircuitBreaker: fast-fail protection against upstream outages (OpenAI, S3, etc.)
 *    with half-open probe recovery.
 *  - SingleflightMap: in-flight promise coalescing (thundering-herd elimination).
 *  - BoundedLruCache: O(1) TTL + max-entry LRU cache (strict memory cap).
 *  - KeyedMutex: per-key (e.g. per-thread) async serialization queue (eliminates race conditions).
 *  - retryWithJitter: exponential backoff with full jitter + Retry-After header support.
 */

export class BulkheadRejectedError extends Error {
  readonly code = 'BULKHEAD_REJECTED';
  constructor(message: string) {
    super(message);
    this.name = 'BulkheadRejectedError';
  }
}

export class CircuitOpenError extends Error {
  readonly code = 'CIRCUIT_OPEN';
  readonly retryAfterMs: number;
  constructor(name: string, retryAfterMs: number) {
    super(`Upstream circuit "${name}" is temporarily open; retry in ${Math.ceil(retryAfterMs / 1000)}s.`);
    this.name = 'CircuitOpenError';
    this.retryAfterMs = retryAfterMs;
  }
}

interface SemaphoreWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
  cleanupAbort?: () => void;
  settled: boolean;
}

export class AsyncSemaphore {
  private active = 0;
  private readonly queue: SemaphoreWaiter[] = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueued = 250,
    private readonly label = 'bulkhead',
  ) {}

  get metrics(): { active: number; queued: number; maxConcurrent: number; maxQueued: number } {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.maxConcurrent,
      maxQueued: this.maxQueued,
    };
  }

  async acquire(options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<() => void> {
    if (options.signal?.aborted) {
      throw new BulkheadRejectedError(`${this.label} aborted before acquiring slot.`);
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return this.makeReleaser();
    }
    if (this.queue.length >= this.maxQueued) {
      throw new BulkheadRejectedError(
        `${this.label} is saturated (${this.active} active, ${this.queue.length} queued); please retry shortly.`,
      );
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: SemaphoreWaiter = { resolve, reject, settled: false };
      const removeFromQueue = () => {
        const idx = this.queue.indexOf(waiter);
        if (idx >= 0) this.queue.splice(idx, 1);
      };

      if (options.timeoutMs && options.timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.cleanupAbort?.();
          removeFromQueue();
          reject(new BulkheadRejectedError(`${this.label} timed out waiting for slot after ${options.timeoutMs}ms.`));
        }, options.timeoutMs);
        waiter.timer.unref?.();
      }

      if (options.signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          if (waiter.timer) clearTimeout(waiter.timer);
          removeFromQueue();
          reject(new BulkheadRejectedError(`${this.label} wait cancelled by caller.`));
        };
        options.signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => options.signal?.removeEventListener('abort', onAbort);
      }

      this.queue.push(waiter);
    });

    return this.makeReleaser();
  }

  private makeReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.settled) continue;
      next.settled = true;
      if (next.timer) clearTimeout(next.timer);
      next.cleanupAbort?.();
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  async run<T>(fn: () => Promise<T>, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const release = await this.acquire(options);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class CircuitBreaker {
  private state: 'closed' | 'open' | 'half_open' = 'closed';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private halfOpenProbes = 0;

  constructor(
    private readonly name: string,
    private readonly options: {
      failureThreshold?: number;
      cooldownMs?: number;
      maxHalfOpenProbes?: number;
    } = {},
  ) {}

  private get failureThreshold(): number {
    return this.options.failureThreshold ?? 8;
  }

  private get cooldownMs(): number {
    return this.options.cooldownMs ?? 15_000;
  }

  private get maxHalfOpenProbes(): number {
    return this.options.maxHalfOpenProbes ?? 2;
  }

  get currentState(): 'closed' | 'open' | 'half_open' {
    if (this.state === 'open' && Date.now() - this.openedAt >= this.cooldownMs) {
      return 'half_open';
    }
    return this.state;
  }

  beforeRequest(): void {
    if (this.state === 'closed') return;
    const elapsed = Date.now() - this.openedAt;
    if (this.state === 'open') {
      if (elapsed < this.cooldownMs) {
        throw new CircuitOpenError(this.name, this.cooldownMs - elapsed);
      }
      this.state = 'half_open';
      this.halfOpenProbes = 0;
    }
    if (this.state === 'half_open') {
      if (this.halfOpenProbes >= this.maxHalfOpenProbes) {
        throw new CircuitOpenError(this.name, 1_500);
      }
      this.halfOpenProbes += 1;
    }
  }

  recordSuccess(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.halfOpenProbes = 0;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = Date.now();
      this.halfOpenProbes = 0;
    }
  }

  reset(): void {
    this.recordSuccess();
  }
}

/** Coalesces concurrent identical in-flight async calls into a single execution (prevents thundering herds). */
export class SingleflightMap<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  get size(): number {
    return this.inflight.size;
  }

  async run(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = fn().finally(() => {
      if (this.inflight.get(key) === promise) {
        this.inflight.delete(key);
      }
    });
    this.inflight.set(key, promise);
    return promise;
  }
}

/** O(1) bounded LRU cache with per-entry TTL; guarantees strict memory ceiling under heavy traffic. */
export class BoundedLruCache<V> {
  private readonly store = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number,
  ) {}

  get size(): number {
    return this.store.size;
  }

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency (Map preserves insertion order)
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, ttlMs = this.defaultTtlMs): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * Per-key async mutex that serializes concurrent operations touching the same logical resource
 * (e.g. two simultaneous messages on the same conversation thread) while allowing different
 * threads/tenants to execute with 100% parallelism.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  get activeKeys(): number {
    return this.tails.size;
  }

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    const nextTail = prev.then(() => gate);
    this.tails.set(key, nextTail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === nextTail) {
        this.tails.delete(key);
      }
    }
  }
}

export interface RetryWithJitterOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  shouldRetry: (err: unknown, attempt: number) => boolean;
  extractRetryAfterMs?: (err: unknown) => number | null;
  onRetry?: (info: { attempt: number; delayMs: number; err: unknown }) => void;
  signal?: AbortSignal;
}

export async function retryWithJitter<T>(
  op: (attempt: number) => Promise<T>,
  options: RetryWithJitterOptions,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw lastError ?? new Error('Operation aborted before retry');
    }
    try {
      return await op(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= options.maxAttempts || !options.shouldRetry(err, attempt)) {
        throw err;
      }
      const retryAfter = options.extractRetryAfterMs?.(err) ?? null;
      const expDelay = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
      // Full jitter avoids synchronized thundering-herd retry spikes across 10k clients
      const jittered = Math.floor(Math.random() * expDelay) + Math.floor(expDelay * 0.25);
      const delayMs =
        retryAfter !== null && retryAfter > 0
          ? Math.min(options.maxDelayMs, retryAfter)
          : Math.min(options.maxDelayMs, jittered);
      options.onRetry?.({ attempt, delayMs, err });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          options.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, delayMs);
        timer.unref?.();
        const onAbort = () => {
          clearTimeout(timer);
          reject(err);
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
  throw lastError;
}
