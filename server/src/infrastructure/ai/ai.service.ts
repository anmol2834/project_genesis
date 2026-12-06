import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { toJSONSchema } from 'zod';
import { DEFAULT_EMBEDDING_DIMENSIONS } from '../database/schema/core.schema.js';
import type {
  AiProviderContract,
  EmbeddingResponse,
  StructuredPromptRequest,
  StructuredPromptResponse,
} from './ai.types.js';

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

@Injectable()
export class AiService implements AiProviderContract, OnModuleInit {
  private openaiClient: OpenAI | null = null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  get provider(): 'mock' | 'openai' {
    return this.configService.get<'mock' | 'openai'>('ai.provider', 'mock');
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
        model: 'mock-deterministic-embedding-v1',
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

    const response = await this.getOpenAiClient().embeddings.create({
      model,
      input,
      dimensions,
    });

    return {
      provider: 'openai',
      model: response.model,
      dimensions: response.data[0]?.embedding.length ?? dimensions,
      vector: response.data[0]?.embedding ?? [],
    };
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

    const jsonSchema = toJSONSchema(request.outputSchema) as Record<
      string,
      unknown
    >;

    const completion = await this.getOpenAiClient().chat.completions.create({
      model,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: jsonSchema,
        },
      },
    });

    const content = completion.choices[0]?.message?.content ?? '{}';
    const parsed = request.outputSchema.parse(JSON.parse(content));
    return {
      provider: 'openai',
      model: completion.model,
      output: parsed,
    };
  }
}
