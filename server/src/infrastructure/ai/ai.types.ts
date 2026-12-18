import type { z } from 'zod';

export interface StructuredPromptRequest<TOutput> {
  systemPrompt: string;
  userPrompt: string;
  outputSchema: z.ZodType<TOutput>;
  schemaName: string;
  /** Explicit per-call timeout in ms (defaults to 15,000 ms). */
  timeoutMs?: number;
  /** Optional upper bound on output tokens. */
  maxOutputTokens?: number;
  /** Optional abort signal propagated from an absolute request deadline. */
  signal?: AbortSignal;
}

export interface StructuredPromptResponse<TOutput> {
  provider: 'mock' | 'openai';
  model: string;
  output: TOutput;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
  };
}

export interface EmbeddingResponse {
  provider: 'mock' | 'openai';
  model: string;
  dimensions: number;
  vector: number[];
}

export interface EmbeddingBatchResponse {
  provider: 'mock' | 'openai';
  model: string;
  dimensions: number;
  /** vectors[i] is the embedding of inputs[i] (validated position by position). */
  vectors: number[][];
  promptTokens: number;
}

export class EmbeddingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingValidationError';
  }
}

export interface AiProviderContract {
  embedText(input: string): Promise<EmbeddingResponse>;
  generateStructured<TOutput>(
    request: StructuredPromptRequest<TOutput>,
  ): Promise<StructuredPromptResponse<TOutput>>;
}
