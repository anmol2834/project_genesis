import { Body, Controller, Get, HttpStatus, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import {
  batchStockDecisionsSchema,
  bulkStockSnapshotSchema,
  stockDecisionSchema,
  workspaceTaxSettingsSchema,
} from '../dto/pricing.contracts.js';
import { CommercialPricingService } from '../services/commercial-pricing.service.js';

function authorizeProjection(access: WorkspaceAccess, requested?: string): Projection {
  if (requested === 'internal') {
    if (!access.capabilities.includes('knowledge.read_internal')) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'internal_projection_denied',
        'Your role does not permit internal-scope pricing or stock access.',
      );
    }
    return 'internal';
  }
  return 'buyer';
}

@ApiTags('pricing')
@Controller({ path: 'workspaces/:workspaceId/pricing', version: '1' })
export class PricingController {
  constructor(@Inject(CommercialPricingService) private readonly pricing: CommercialPricingService) {}

  @Get('resolve')
  @RequireWorkspace('knowledge.read')
  resolvePrice(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query('entityId') entityId: string,
    @Query('quantity') quantity?: string,
    @Query('buyerScope') buyerScope?: string,
    @Query('currency') currency?: string,
    @Query('basis') basis?: string,
    @Query('projection') projection?: string,
  ) {
    if (!entityId) throw apiError(HttpStatus.BAD_REQUEST, 'missing_entity_id', 'entityId is required.');
    const effective = authorizeProjection(access, projection);
    return this.pricing.resolveEntityPrice(access.workspaceId, {
      entityId,
      projection: effective,
      quantity: quantity ?? null,
      buyerScope: buyerScope ?? null,
      currency: currency ?? null,
      basis: basis ?? null,
    });
  }

  @Get('stock/:entityId')
  @RequireWorkspace('knowledge.read')
  getStock(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entityId') entityId: string,
    @Query('location') location?: string,
    @Query('basis') basis?: 'available_to_sell' | 'physical_on_hand' | 'service_capacity',
    @Query('requestedQuantity') requestedQuantity?: string,
    @Query('projection') projection?: string,
  ) {
    const effective = authorizeProjection(access, projection);
    return this.pricing.getStockSnapshot(access.workspaceId, {
      entityId,
      projection: effective,
      location: location ?? 'default',
      basis,
      requestedQuantity: requestedQuantity ?? null,
    });
  }

  @Post('stock/bulk')
  @RequireWorkspace('knowledge.read')
  getStockBulk(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body() body: unknown,
  ) {
    const parsed = bulkStockSnapshotSchema.safeParse(body);
    if (!parsed.success) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_bulk_stock_request', parsed.error.issues[0]?.message ?? 'Invalid bulk stock request.');
    }
    const effective = authorizeProjection(access, parsed.data.projection);
    return this.pricing.getStockSnapshotsBulk(access.workspaceId, {
      projection: effective,
      items: parsed.data.items,
    });
  }

  @Post('stock/decisions/batch')
  @RequireWorkspace('stock.verify')
  recordStockDecisionsBatch(
    @CurrentWorkspace() access: WorkspaceAccess,
    @CurrentUser() user: AuthContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = batchStockDecisionsSchema.safeParse(body);
    if (!parsed.success) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_stock_decision_batch', parsed.error.issues[0]?.message ?? 'Invalid stock decision batch.');
    }
    return this.pricing.recordStockDecisionsBatch(access.workspaceId, user.userId, parsed.data.decisions, String(req.id));
  }

  @Post('stock/decisions')
  @RequireWorkspace('stock.verify')
  recordStockDecision(
    @CurrentWorkspace() access: WorkspaceAccess,
    @CurrentUser() user: AuthContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = stockDecisionSchema.safeParse(body);
    if (!parsed.success) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_stock_decision', parsed.error.issues[0]?.message ?? 'Invalid stock decision.');
    }
    return this.pricing.recordStockDecision(access.workspaceId, user.userId, parsed.data, String(req.id));
  }

  @Get('tax-settings')
  @RequireWorkspace('tax.manage')
  getTaxSettings(@CurrentWorkspace() access: WorkspaceAccess) {
    return this.pricing.getTaxSettings(access.workspaceId);
  }

  @Patch('tax-settings')
  @RequireWorkspace('tax.manage')
  updateTaxSettings(
    @CurrentWorkspace() access: WorkspaceAccess,
    @CurrentUser() user: AuthContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = workspaceTaxSettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_tax_settings', parsed.error.issues[0]?.message ?? 'Invalid tax settings.');
    }
    return this.pricing.updateTaxSettings(access.workspaceId, user.userId, parsed.data, String(req.id));
  }
}
