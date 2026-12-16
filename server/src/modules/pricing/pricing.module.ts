import { Module } from '@nestjs/common';
import { PricingController } from './controllers/pricing.controller.js';
import { CommercialPricingService } from './services/commercial-pricing.service.js';

@Module({
  controllers: [PricingController],
  providers: [CommercialPricingService],
  exports: [CommercialPricingService],
})
export class PricingModule {}
