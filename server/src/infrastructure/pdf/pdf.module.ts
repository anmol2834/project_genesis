import { Module } from '@nestjs/common';
import { PdfDirectEditorService } from './pdf-direct-editor.service.js';
import { PdfService } from './pdf.service.js';

@Module({
  providers: [PdfService, PdfDirectEditorService],
  exports: [PdfService, PdfDirectEditorService],
})
export class PdfModule {}
