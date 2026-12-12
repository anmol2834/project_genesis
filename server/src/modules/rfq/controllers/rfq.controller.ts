import { Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { RfqService } from '../services/rfq.service.js';

const uuid = z.string().uuid();
const audienceSchema = z.enum(['buyer', 'internal']).default('buyer');

function resolveAudience(access: WorkspaceAccess, requested: Projection): Projection {
  if (requested === 'internal' && !access.capabilities.includes('knowledge.read_internal')) {
    throw apiError(HttpStatus.FORBIDDEN, 'internal_projection_denied', 'Your role does not permit internal-scope RFQ access.');
  }
  return requested;
}

@ApiTags('rfqs')
@Controller({ path: 'workspaces/:workspaceId/rfqs', version: '1' })
export class RfqController {
  constructor(@Inject(RfqService) private readonly rfq: RfqService) {}

  @RequireWorkspace('knowledge.read')
  @Get()
  list(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ audience: audienceSchema, limit: z.coerce.number().int().min(1).max(100).optional() }) })
    query: { audience: Projection; limit?: number },
  ) {
    return this.rfq.listJobs(access.workspaceId, resolveAudience(access, query.audience), query.limit);
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId')
  get(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.rfq.getJob(access.workspaceId, rfqJobId, resolveAudience(access, query.audience));
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId/lines')
  lines(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        status: z.enum(['pending', 'verified', 'clarification_needed', 'no_verified_match', 'failed']).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      }),
    })
    query: { audience: Projection; status?: string; page: number; pageSize: number },
  ) {
    return this.rfq.listLines(access.workspaceId, rfqJobId, resolveAudience(access, query.audience), {
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @RequireWorkspace('knowledge.read')
  @Post(':rfqJobId/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
  ) {
    return this.rfq.cancel(access.workspaceId, user.userId, rfqJobId);
  }

  @RequireWorkspace('knowledge.read')
  @Post(':rfqJobId/retry')
  @HttpCode(200)
  retry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
  ) {
    return this.rfq.retryFailed(access.workspaceId, user.userId, rfqJobId);
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId/export')
  async exportCsv(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
    @Res() reply: FastifyReply,
  ) {
    const audience = resolveAudience(access, query.audience);
    const { fileName, csv } = await this.rfq.exportCsv(access.workspaceId, rfqJobId, audience);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .send(csv);
  }
}
