import type { z } from 'zod';

export interface StructuredPromptRequest<TOutput> {
  systemPrompt: string;
  userPrompt: string;
  outputSchema: z.ZodType<TOutput>;
  schemaName: string;
}

export interface StructuredPromptResponse<TOutput> {
  provider: 'mock' | 'openai';
  model: string;
  output: TOutput;
}

export interface EmbeddingResponse {
  provider: 'mock' | 'openai';
  model: string;
  dimensions: number;
  vector: number[];
}

export interface AiProviderContract {
  embedText(input: string): Promise<EmbeddingResponse>;
  generateStructured<TOutput>(
    request: StructuredPromptRequest<TOutput>,
  ): Promise<StructuredPromptResponse<TOutput>>;
}
