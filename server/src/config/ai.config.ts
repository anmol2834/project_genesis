import { registerAs } from '@nestjs/config';

export const aiConfig = registerAs('ai', () => ({
  provider: (process.env.AI_PROVIDER ?? 'mock') as 'mock' | 'openai',
  openaiApiKey: process.env.OPENAI_API_KEY,
  chatModel: process.env.OPENAI_CHAT_MODEL,
  embeddingModel: process.env.OPENAI_EMBEDDING_MODEL,
  embeddingDimensions: Number(process.env.EMBEDDING_DIMENSIONS ?? 1536),
  ocrProvider: (process.env.OCR_PROVIDER ?? 'mock') as 'mock' | 'textract',
  textractRegion: process.env.AWS_TEXTRACT_REGION ?? 'us-east-1',
  pdfRenderTimeoutMs: Number(process.env.PDF_RENDER_TIMEOUT_MS ?? 15_000),
}));
