import { Module } from '@nestjs/common';
import { DocumentProcessingService } from './document-processing.service.js';
import { OcrAdapter } from './ocr.adapter.js';

@Module({
  providers: [DocumentProcessingService, OcrAdapter],
  exports: [DocumentProcessingService, OcrAdapter],
})
export class DocumentsModule {}
