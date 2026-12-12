import { registerAs } from '@nestjs/config';

export const knowledgeConfig = registerAs('knowledge', () => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const inApi = process.env.KNOWLEDGE_WORKER_IN_API;
  return {
    // Development runs parsing and indexing inside the API process so a single
    // `npm run start:dev` works end to end; production uses `worker:prod`.
    workerInApi: inApi === undefined ? nodeEnv !== 'production' && nodeEnv !== 'test' : inApi === 'true',
    workerConcurrency: Number(process.env.KNOWLEDGE_WORKER_CONCURRENCY ?? 2),
    embedBatchSize: Number(process.env.KNOWLEDGE_EMBED_BATCH_SIZE ?? 256),
    embedConcurrency: Number(process.env.KNOWLEDGE_EMBED_CONCURRENCY ?? 4),
    embedTimeoutMs: Number(process.env.KNOWLEDGE_EMBED_TIMEOUT_MS ?? 45_000),
    maxRowsPerFile: Number(process.env.KNOWLEDGE_MAX_ROWS_PER_FILE ?? 50_000),
    maxDocumentPages: Number(process.env.KNOWLEDGE_MAX_DOCUMENT_PAGES ?? 400),
    // Columns are mapped by the local open-source model, unmatched columns become
    // new typed fields and conflicts are resolved by rule: no manual mapping step.
    autoMap: (process.env.KNOWLEDGE_AUTO_MAP ?? 'true') === 'true',
    // A clean auto-mapped import is published as its uploader when they may publish.
    autoPublish: (process.env.KNOWLEDGE_AUTO_PUBLISH ?? 'true') === 'true',
    // 'model' = local multilingual embedding model; 'rules' = deterministic matching only.
    mapper: (process.env.KNOWLEDGE_MAPPER ?? 'model') as 'model' | 'rules',
    mapperModel: process.env.KNOWLEDGE_MAPPER_MODEL ?? 'Xenova/multilingual-e5-small',
    modelCacheDir: process.env.KNOWLEDGE_MODEL_CACHE_DIR,
    defaultCurrency: process.env.KNOWLEDGE_DEFAULT_CURRENCY ?? 'INR',
  };
});
