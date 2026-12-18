/**
 * Local open-source embedding model for column mapping
 * (default Xenova/multilingual-e5-small, ONNX, quantized, CPU, ~120 MB).
 *
 * - Runs inside this process: no external API, no per-call cost, no data
 *   leaves the server. Only headers and a few sample values are embedded.
 * - Loaded once on first use and shared; field vectors are cached.
 * - If the model cannot load (offline first run, disk), mapping falls back
 *   to deterministic rules instead of failing the upload.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { TextEmbedder } from '../domain/column-intelligence.js';
import { fieldTexts } from '../domain/column-intelligence.js';
import type { TargetField } from '../domain/field-schema.js';

type FeatureExtractor = (texts: string[], options: { pooling: 'mean'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

const RETRY_AFTER_MS = 10 * 60_000;

@Injectable()
export class ColumnModelService implements TextEmbedder {
  private readonly logger = new Logger(ColumnModelService.name);
  private loading: Promise<FeatureExtractor | null> | null = null;
  private extractorReady = false;
  private failedAt = 0;
  private readonly fieldCache = new Map<string, number[][]>();

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  get enabled(): boolean {
    return this.config.get<string>('knowledge.mapper', 'model') === 'model';
  }

  get modelName(): string {
    return this.config.get<string>('knowledge.mapperModel', 'Xenova/multilingual-e5-small');
  }

  get isReady(): boolean {
    return this.extractorReady;
  }

  getStatus() {
    return {
      enabled: this.enabled,
      model: this.modelName,
      ready: this.extractorReady,
      recentlyFailed: this.failedAt > 0 && Date.now() - this.failedAt < RETRY_AFTER_MS,
      cachedFieldSets: this.fieldCache.size,
    };
  }

  private load(): Promise<FeatureExtractor | null> {
    if (this.loading) return this.loading;
    if (Date.now() - this.failedAt < RETRY_AFTER_MS) return Promise.resolve(null);
    const model = this.config.get<string>('knowledge.mapperModel', 'Xenova/multilingual-e5-small');
    this.loading = (async () => {
      const started = Date.now();
      try {
        const transformers = await import('@huggingface/transformers');
        const cacheDir = this.config.get<string>('knowledge.modelCacheDir');
        if (cacheDir) transformers.env.cacheDir = cacheDir;
        const extractor = (await transformers.pipeline('feature-extraction', model, { dtype: 'q8' })) as unknown as FeatureExtractor;
        this.extractorReady = true;
        this.logger.log({ model, loadMs: Date.now() - started }, 'Column mapping model ready');
        return extractor;
      } catch (error) {
        this.failedAt = Date.now();
        this.loading = null;
        this.logger.warn({ model, err: error instanceof Error ? error.message : 'unknown' }, 'Column mapping model unavailable; using rules');
        return null;
      }
    })();
    return this.loading;
  }

  /** The model, or null when it is disabled or could not load. */
  async embedder(): Promise<TextEmbedder | null> {
    if (!this.enabled) return null;
    return (await this.load()) ? this : null;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    if (!extractor) throw new Error('Column mapping model unavailable');
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const result = await extractor(texts.slice(i, i + 64), { pooling: 'mean', normalize: true });
      out.push(...result.tolist());
    }
    return out;
  }

  /** Cached vectors for the field catalogue (one per field name; fields never change at runtime). */
  async fieldVectors(fields: readonly TargetField[]): Promise<Map<string, number[][]>> {
    const keyOf = (f: TargetField) => `${f.key}|${f.label}|${f.synonyms.length}`;
    const missing = fields.filter((f) => !this.fieldCache.has(keyOf(f)));
    if (missing.length) {
      const texts = missing.map(fieldTexts);
      const vectors = await this.embed(texts.flat());
      let cursor = 0;
      missing.forEach((f, i) => {
        this.fieldCache.set(keyOf(f), vectors.slice(cursor, cursor + texts[i].length));
        cursor += texts[i].length;
      });
    }
    return new Map(fields.map((f) => [f.key, this.fieldCache.get(keyOf(f))!]));
  }
}
