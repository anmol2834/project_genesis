import { Module } from '@nestjs/common';
import { PdfModule } from '../../infrastructure/pdf/pdf.module.js';
import { StorageModule } from '../../infrastructure/storage/storage.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { KnowledgeCoreModule } from '../knowledge/knowledge-core.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { QuotationsController } from './controllers/quotations.controller.js';
import { BrandAssetsService } from './services/brand-assets.service.js';
import { QuotationsService } from './services/quotations.service.js';
import { WorkspaceTemplateService } from './services/workspace-template.service.js';

@Module({
  imports: [KnowledgeCoreModule, PricingModule, CustomersModule, PdfModule, StorageModule],
  controllers: [QuotationsController],
  providers: [QuotationsService, BrandAssetsService, WorkspaceTemplateService],
  exports: [QuotationsService, BrandAssetsService, WorkspaceTemplateService],
})
export class QuotationsModule {}
