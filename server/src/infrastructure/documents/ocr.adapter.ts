import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DetectDocumentTextCommand,
  TextractClient,
} from '@aws-sdk/client-textract';
import type { OcrResult } from './document-processing.types.js';

@Injectable()
export class OcrAdapter {
  private textractClient: TextractClient | null = null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  get provider(): 'mock' | 'textract' {
    return this.configService.get<'mock' | 'textract'>('ai.ocrProvider', 'mock');
  }

  private getTextractClient(): TextractClient {
    if (!this.textractClient) {
      const region = this.configService.get<string>(
        'ai.textractRegion',
        'us-east-1',
      );
      this.textractClient = new TextractClient({ region });
    }
    return this.textractClient;
  }

  async detectText(imageOrPdfBytes: Buffer): Promise<OcrResult> {
    if (this.provider === 'mock') {
      return {
        provider: 'mock',
        lines: [
          {
            text: `mock-ocr-bytes:${imageOrPdfBytes.byteLength}`,
            confidence: 1,
          },
        ],
      };
    }

    if (imageOrPdfBytes.byteLength === 0) {
      throw new ServiceUnavailableException('Empty buffer sent to Textract OCR');
    }

    const result = await this.getTextractClient().send(
      new DetectDocumentTextCommand({
        Document: { Bytes: imageOrPdfBytes },
      }),
    );

    const lines = (result.Blocks ?? [])
      .filter((block) => block.BlockType === 'LINE' && typeof block.Text === 'string')
      .map((block) => {
        const bb = block.Geometry?.BoundingBox;
        const geometry =
          bb &&
          typeof bb.Left === 'number' &&
          typeof bb.Top === 'number' &&
          typeof bb.Width === 'number' &&
          typeof bb.Height === 'number'
            ? { left: bb.Left, top: bb.Top, width: bb.Width, height: bb.Height }
            : null;
        return {
          text: block.Text as string,
          confidence: block.Confidence ?? 0,
          page: typeof block.Page === 'number' ? block.Page : 1,
          geometry,
        };
      });

    return {
      provider: 'textract',
      lines,
    };
  }
}
