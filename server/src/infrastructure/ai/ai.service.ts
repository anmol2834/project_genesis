import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { toJSONSchema } from 'zod';
import {
  AsyncSemaphore,
  BoundedLruCache,
  CircuitBreaker,
  SingleflightMap,
  retryWithJitter,
} from '../../common/utils/resilience.js';
import { CacheService } from '../cache/cache.service.js';
import { DEFAULT_EMBEDDING_DIMENSIONS } from '../database/schema/core.schema.js';
import {
  type AiProviderContract,
  type EmbeddingBatchResponse,
  type EmbeddingResponse,
  EmbeddingValidationError,
  StructuredPromptRequest,
  StructuredPromptResponse,
} from './ai.types.js';

function isRetryableOpenAiError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; code?: string; name?: string; message?: string };
  if (e.name === 'AbortError' || e.name === 'APIUserAbortError') return false;
  if (typeof e.status === 'number') {
    return e.status === 429 || e.status === 408 || e.status === 409 || e.status >= 500;
  }
  const msg = `${e.code ?? ''} ${e.message ?? ''}`;
  return /(?:429|rate.?limit|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket\s+hang\s+up|fetch\s+failed|502|503|504|temporarily\s+unavailable)/i.test(
    msg,
  );
}

function extractOpenAiRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const headers = (err as { headers?: Record<string, string | undefined> | Headers }).headers;
  if (!headers) return null;
  const getHeader = (name: string): string | null => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name);
    }
    const rec = headers as Record<string, string | undefined>;
    return rec[name] ?? rec[name.toLowerCase()] ?? null;
  };
  const msRaw = getHeader('retry-after-ms');
  if (msRaw && /^\d+(?:\.\d+)?$/.test(msRaw.trim())) {
    return Math.ceil(Number(msRaw.trim()));
  }
  const secRaw = getHeader('retry-after');
  if (secRaw && /^\d+(?:\.\d+)?$/.test(secRaw.trim())) {
    return Math.ceil(Number(secRaw.trim()) * 1000);
  }
  return null;
}

/** Model id used for embeddings, also for the mock (so vectors never mix). */
export const MOCK_EMBEDDING_MODEL = 'mock-deterministic-embedding-v1';

export function buildDeterministicFixtureEmbedding(
  input: string,
  dimensions: number,
): number[] {
  const vec = Array.from({ length: dimensions }, () => 0);
  const tokens = input
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);

  const sourceTokens = tokens.length > 0 ? tokens : ['empty'];
  for (const token of sourceTokens) {
    const digest = createHash('sha256').update(token).digest();
    const primaryIndex = digest.readUInt32BE(0) % dimensions;
    const secondaryIndex = digest.readUInt32BE(4) % dimensions;
    vec[primaryIndex] += 1;
    vec[secondaryIndex] += 0.5;
  }

  let magnitude = 0;
  for (const val of vec) {
    magnitude += val * val;
  }
  const norm = Math.sqrt(magnitude) || 1;
  return vec.map((val) => Number((val / norm).toFixed(6)));
}

export function normalizeOpenAiStrictSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => normalizeOpenAiStrictSchema(item));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const record = { ...(node as Record<string, unknown>) };
  delete record.$schema;
  delete record.default;

  if (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties)) {
    const props = record.properties as Record<string, unknown>;
    const normalizedProps: Record<string, unknown> = {};
    const existingRequired = new Set(
      Array.isArray(record.required) ? record.required.filter((k): k is string => typeof k === 'string') : [],
    );

    for (const [key, value] of Object.entries(props)) {
      let normalized = normalizeOpenAiStrictSchema(value);
      // OpenAI strict mode requires every key in `properties` to be in `required`.
      // If a field was optional in Zod, allow null so strict validation still passes.
      if (!existingRequired.has(key) && normalized && typeof normalized === 'object' && !Array.isArray(normalized)) {
        const sub = normalized as Record<string, unknown>;
        if (typeof sub.type === 'string' && sub.type !== 'null') {
          normalized = { ...sub, type: [sub.type, 'null'] };
        } else if (Array.isArray(sub.type) && !sub.type.includes('null')) {
          normalized = { ...sub, type: [...sub.type, 'null'] };
        } else if (Array.isArray(sub.anyOf) && !sub.anyOf.some((x) => (x as Record<string, unknown>)?.type === 'null')) {
          normalized = { ...sub, anyOf: [...sub.anyOf, { type: 'null' }] };
        }
      }
      normalizedProps[key] = normalized;
    }

    record.properties = normalizedProps;
    record.required = Object.keys(normalizedProps);
    record.additionalProperties = false;
  }

  if (record.items !== undefined) {
    record.items = normalizeOpenAiStrictSchema(record.items);
  }
  if (Array.isArray(record.anyOf)) {
    record.anyOf = record.anyOf.map((item) => normalizeOpenAiStrictSchema(item));
  }
  if (Array.isArray(record.oneOf)) {
    record.oneOf = record.oneOf.map((item) => normalizeOpenAiStrictSchema(item));
  }
  if (Array.isArray(record.allOf)) {
    record.allOf = record.allOf.map((item) => normalizeOpenAiStrictSchema(item));
  }
  if (record.$defs && typeof record.$defs === 'object') {
    const defs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record.$defs as Record<string, unknown>)) {
      defs[k] = normalizeOpenAiStrictSchema(v);
    }
    record.$defs = defs;
  }

  return record;
}

@Injectable()
export class AiService implements AiProviderContract, OnModuleInit {
  private readonly logger = new Logger(AiService.name);
  private openaiClient: OpenAI | null = null;
  // Separate concurrency bulkheads + circuit breakers for Chat vs Embeddings so bursts
  // never trigger 429 cascades, socket exhaustion, or cross-feature starvation.
  private readonly chatBulkhead = new AsyncSemaphore(32, 250, 'openai-chat');
  private readonly embedBulkhead = new AsyncSemaphore(24, 300, 'openai-embed');
  private readonly chatCircuit = new CircuitBreaker('openai-chat', { failureThreshold: 10, cooldownMs: 12_000 });
  private readonly embedCircuit = new CircuitBreaker('openai-embed', { failureThreshold: 10, cooldownMs: 12_000 });
  // L1 LRU cache (2,000 hot embeddings, 15 min) + Singleflight coalescing (10k users -> 1 upstream call per unique query)
  private readonly embedCache = new BoundedLruCache<EmbeddingResponse>(2_000, 15 * 60_000);
  private readonly embedSingleflight = new SingleflightMap<EmbeddingResponse>();

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Optional() @Inject(CacheService) private readonly cache?: CacheService,
  ) {}

  getResilienceMetrics() {
    return {
      chatBulkhead: this.chatBulkhead.metrics,
      embedBulkhead: this.embedBulkhead.metrics,
      chatCircuit: this.chatCircuit.currentState,
      embedCircuit: this.embedCircuit.currentState,
      embedCacheSize: this.embedCache.size,
      embedInFlight: this.embedSingleflight.size,
    };
  }

  get provider(): 'mock' | 'openai' {
    return this.configService.get<'mock' | 'openai'>('ai.provider', 'mock');
  }

  get isProduction(): boolean {
    const env = this.configService.get<string>('app.nodeEnv') ?? process.env.NODE_ENV ?? 'development';
    return env === 'production';
  }

  get isMockEmbedding(): boolean {
    return this.provider === 'mock' || this.embeddingModel === MOCK_EMBEDDING_MODEL;
  }

  private validateVector(vector: unknown, dimensions: number, index: number): number[] {
    if (!Array.isArray(vector) || vector.length !== dimensions) {
      throw new EmbeddingValidationError(`Embedding ${index} has ${(vector as unknown[] | undefined)?.length} dimensions, expected ${dimensions}`);
    }
    let normSq = 0;
    for (const value of vector) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new EmbeddingValidationError(`Embedding ${index} contains non-finite values`);
      }
      normSq += value * value;
    }
    const norm = Math.sqrt(normSq);
    if (norm < 1e-6) {
      throw new EmbeddingValidationError(`Embedding ${index} has invalid zero/near-zero magnitude (${norm})`);
    }
    return vector as number[];
  }

  get embeddingDimensions(): number {
    return this.configService.get<number>(
      'ai.embeddingDimensions',
      DEFAULT_EMBEDDING_DIMENSIONS,
    );
  }

  onModuleInit(): void {
    if (this.embeddingDimensions !== DEFAULT_EMBEDDING_DIMENSIONS) {
      throw new Error(
        `EMBEDDING_DIMENSIONS (${this.embeddingDimensions}) must match database vector column width (${DEFAULT_EMBEDDING_DIMENSIONS})`,
      );
    }
  }

  private getOpenAiClient(): OpenAI {
    if (!this.openaiClient) {
      const apiKey = this.configService.get<string>('ai.openaiApiKey');
      if (!apiKey) {
        throw new Error('OPENAI_API_KEY is required when AI_PROVIDER=openai');
      }
      this.openaiClient = new OpenAI({ apiKey });
    }
    return this.openaiClient;
  }

  async embedText(input: string): Promise<EmbeddingResponse> {
    const dimensions = this.embeddingDimensions;
    if (this.provider === 'mock') {
      return {
        provider: 'mock',
        model: MOCK_EMBEDDING_MODEL,
        dimensions,
        vector: buildDeterministicFixtureEmbedding(input, dimensions),
      };
    }

    const model = this.configService.get<string>('ai.embeddingModel');
    if (!model) {
      throw new Error(
        'OPENAI_EMBEDDING_MODEL is required when AI_PROVIDER=openai',
      );
    }

    const normInput = input.trim();
    const cacheKey = `emb:v1:${model}:${dimensions}:${createHash('sha256').update(normInput).digest('hex')}`;
    const l1Hit = this.embedCache.get(cacheKey);
    if (l1Hit) return l1Hit;

    return this.embedSingleflight.run(cacheKey, async () => {
      const l2Hit = await this.cache?.getJson<EmbeddingResponse>(cacheKey);
      if (l2Hit && Array.isArray(l2Hit.vector) && l2Hit.vector.length === dimensions) {
        this.embedCache.set(cacheKey, l2Hit);
        return l2Hit;
      }

      this.embedCircuit.beforeRequest();
      try {
        const result = await this.embedBulkhead.run(
          () =>
            retryWithJitter(
              async () => {
                const response = await this.getOpenAiClient().embeddings.create(
                  {
                    model,
                    input: normInput,
                    dimensions,
                    encoding_format: 'float',
                  },
                  { timeout: 12_000, maxRetries: 0 },
                );

                if (!response.model.startsWith(model)) {
                  throw new EmbeddingValidationError(`Provider returned model ${response.model}, expected ${model}`);
                }
                const vector = this.validateVector(response.data[0]?.embedding, dimensions, 0);
                return {
                  provider: 'openai' as const,
                  model,
                  dimensions,
                  vector,
                };
              },
              {
                maxAttempts: 3,
                baseDelayMs: 250,
                maxDelayMs: 3_000,
                shouldRetry: (err) => isRetryableOpenAiError(err),
                extractRetryAfterMs: extractOpenAiRetryAfterMs,
                onRetry: ({ attempt, delayMs, err }) => {
                  this.logger.warn(
                    { attempt, delayMs, err: err instanceof Error ? err.message : 'unknown' },
                    'OpenAI embedText transient/429 error; backing off with jitter',
                  );
                },
              },
            ),
          { timeoutMs: 8_000 },
        );
        this.embedCircuit.recordSuccess();
        this.embedCache.set(cacheKey, result);
        void this.cache?.setJson(cacheKey, result, 30 * 60_000);
        return result;
      } catch (err) {
        if (isRetryableOpenAiError(err)) this.embedCircuit.recordFailure();
        throw err;
      }
    });
  }

  /** Configured embedding model id (the one every stored vector must match). */
  get embeddingModel(): string {
    if (this.provider === 'mock') return MOCK_EMBEDDING_MODEL;
    const model = this.configService.get<string>('ai.embeddingModel');
    if (!model) throw new Error('OPENAI_EMBEDDING_MODEL is required when AI_PROVIDER=openai');
    return model;
  }

  /**
   * Embeds a batch in one provider call and validates the whole response
   * before returning it: count, positions, model, finite values and exact
   * dimension. Any mismatch throws EmbeddingValidationError so the caller
   * writes nothing for this batch.
   */
  async embedBatch(inputs: string[], options: { timeoutMs?: number } = {}): Promise<EmbeddingBatchResponse> {
    const dimensions = this.embeddingDimensions;
    if (inputs.length === 0) {
      return { provider: this.provider, model: this.embeddingModel, dimensions, vectors: [], promptTokens: 0 };
    }
    if (this.provider === 'mock') {
      return {
        provider: 'mock',
        model: MOCK_EMBEDDING_MODEL,
        dimensions,
        vectors: inputs.map((input) => buildDeterministicFixtureEmbedding(input, dimensions)),
        promptTokens: 0,
      };
    }
    const model = this.embeddingModel;
    this.embedCircuit.beforeRequest();
    try {
      const response = await this.embedBulkhead.run(
        () =>
          retryWithJitter(
            () =>
              this.getOpenAiClient().embeddings.create(
                { model, input: inputs, dimensions, encoding_format: 'float' },
                { timeout: options.timeoutMs ?? 30_000, maxRetries: 0 },
              ),
            {
              maxAttempts: 3,
              baseDelayMs: 400,
              maxDelayMs: 5_000,
              shouldRetry: (err) => isRetryableOpenAiError(err),
              extractRetryAfterMs: extractOpenAiRetryAfterMs,
              onRetry: ({ attempt, delayMs, err }) => {
                this.logger.warn(
                  { attempt, delayMs, batchSize: inputs.length, err: err instanceof Error ? err.message : 'unknown' },
                  'OpenAI embedBatch transient/429 error; backing off with jitter',
                );
              },
            },
          ),
        { timeoutMs: options.timeoutMs ?? 20_000 },
      );
      this.embedCircuit.recordSuccess();
      if (!response.model.startsWith(model)) {
        throw new EmbeddingValidationError(`Provider returned model ${response.model}, expected ${model}`);
      }
      if (response.data.length !== inputs.length) {
        throw new EmbeddingValidationError(`Expected ${inputs.length} embeddings, got ${response.data.length}`);
      }
      const vectors: number[][] = Array.from({ length: inputs.length });
      for (const item of response.data) {
        if (!Number.isInteger(item.index) || item.index < 0 || item.index >= inputs.length || vectors[item.index]) {
          throw new EmbeddingValidationError(`Invalid or duplicate embedding position ${item.index}`);
        }
        vectors[item.index] = this.validateVector(item.embedding, dimensions, item.index);
      }
      return {
        provider: 'openai',
        model,
        dimensions,
        vectors,
        promptTokens: response.usage?.prompt_tokens ?? 0,
      };
    } catch (err) {
      if (isRetryableOpenAiError(err)) this.embedCircuit.recordFailure();
      throw err;
    }
  }

  async generateStructured<TOutput>(
    request: StructuredPromptRequest<TOutput>,
  ): Promise<StructuredPromptResponse<TOutput>> {
    if (this.provider === 'mock') {
      const candidate = request.outputSchema.parse({
        summary: `mock:${request.schemaName}`,
        ok: true,
      });
      return {
        provider: 'mock',
        model: 'mock-structured-v1',
        output: candidate,
      };
    }

    const model = this.configService.get<string>('ai.chatModel');
    if (!model) {
      throw new Error('OPENAI_CHAT_MODEL is required when AI_PROVIDER=openai');
    }

    const jsonSchema = normalizeOpenAiStrictSchema(
      toJSONSchema(request.outputSchema),
    ) as Record<string, unknown>;

    const started = performance.now();
    this.chatCircuit.beforeRequest();
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.chatBulkhead.run(
        () =>
          retryWithJitter(
            () =>
              this.getOpenAiClient().chat.completions.create(
                {
                  model,
                  messages: [
                    { role: 'system', content: request.systemPrompt },
                    { role: 'user', content: request.userPrompt },
                  ],
                  ...(request.maxOutputTokens ? { max_completion_tokens: request.maxOutputTokens } : {}),
                  response_format: {
                    type: 'json_schema',
                    json_schema: {
                      name: request.schemaName,
                      strict: true,
                      schema: jsonSchema,
                    },
                  },
                },
                {
                  timeout: request.timeoutMs ?? 15_000,
                  maxRetries: 0,
                  ...(request.signal ? { signal: request.signal } : {}),
                },
              ),
            {
              maxAttempts: 3,
              baseDelayMs: 300,
              maxDelayMs: 3_500,
              signal: request.signal,
              shouldRetry: (err) => isRetryableOpenAiError(err),
              extractRetryAfterMs: extractOpenAiRetryAfterMs,
              onRetry: ({ attempt, delayMs, err }) => {
                this.logger.warn(
                  { schema: request.schemaName, attempt, delayMs, err: err instanceof Error ? err.message : 'unknown' },
                  'OpenAI chat completion transient/429 error; backing off with jitter',
                );
              },
            },
          ),
        { timeoutMs: Math.min(request.timeoutMs ?? 15_000, 10_000), signal: request.signal },
      );
      this.chatCircuit.recordSuccess();
    } catch (err) {
      if (isRetryableOpenAiError(err)) this.chatCircuit.recordFailure();
      throw err;
    }

    const content = completion.choices[0]?.message?.content ?? '{}';
    const parsed = request.outputSchema.parse(JSON.parse(content));
    return {
      provider: 'openai',
      model: completion.model,
      output: parsed,
      usage: {
        promptTokens: completion.usage?.prompt_tokens ?? 0,
        completionTokens: completion.usage?.completion_tokens ?? 0,
        durationMs: Number((performance.now() - started).toFixed(2)),
      },
    };
  }
}
