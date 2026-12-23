import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { actorScopeFromAccess } from '../../conversations/thread-access.js';
import { RfqService } from '../services/rfq.service.js';

const uuid = z.string().uuid();
const audienceSchema = z.enum(['buyer', 'internal']).default('buyer');

const createRfqSchema = z.object({
  attachmentIds: z.array(uuid).min(1).max(20),
  threadId: uuid.nullable().optional(),
  turnId: uuid.nullable().optional(),
  audience: audienceSchema,
  idempotencyKey: z.string().trim().min(6).max(160).optional(),
  asyncExtract: z.boolean().optional().default(false),
});

const patchRfqLineSchema = z.object({
  audience: audienceSchema,
  quantity: z.string().regex(/^\d+(\.\d+)?$/).nullable().optional(),
  selectedEntityId: uuid.nullable().optional(),
  exclude: z.boolean().optional(),
  note: z.string().max(400).nullable().optional(),
});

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
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: createRfqSchema }) body: z.infer<typeof createRfqSchema>,
  ) {
    return this.rfq.createFromAttachments(
      access.workspaceId,
      user.userId,
      {
        attachmentIds: body.attachmentIds,
        threadId: body.threadId ?? null,
        turnId: body.turnId ?? null,
        effectiveAudience: resolveAudience(access, body.audience),
        idempotencyKey: body.idempotencyKey ?? `rfq:${body.attachmentIds.slice().sort().join(',')}:${Date.now()}`,
        asyncExtract: body.asyncExtract,
      },
      undefined,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get()
  list(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ audience: audienceSchema, limit: z.coerce.number().int().min(1).max(100).optional() }) })
    query: { audience: Projection; limit?: number },
  ) {
    return this.rfq.listJobs(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query.limit,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get('library')
  listLibrary(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        q: z.string().max(300).optional(),
        status: z.enum(['all', 'queued', 'running', 'completed', 'partial', 'failed', 'cancelled']).optional(),
        quoteStatus: z.enum(['all', 'quoted', 'in_review', 'not_generated']).optional(),
        threadId: uuid.optional(),
        dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
    })
    query: {
      audience: Projection;
      q?: string;
      status?: string;
      quoteStatus?: 'all' | 'quoted' | 'in_review' | 'not_generated';
      threadId?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
    },
  ) {
    return this.rfq.listLibrary(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId')
  get(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.rfq.getJob(
      access.workspaceId,
      rfqJobId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId/attachments')
  attachments(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.rfq.listAttachments(
      access.workspaceId,
      rfqJobId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId/lines')
  lines(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        status: z.enum(['pending', 'verified', 'clarification_needed', 'no_verified_match', 'failed']).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(10),
      }),
    })
    query: { audience: Projection; status?: string; page: number; pageSize: number },
  ) {
    return this.rfq.listLines(
      access.workspaceId,
      rfqJobId,
      resolveAudience(access, query.audience),
      {
        status: query.status,
        page: query.page,
        pageSize: query.pageSize,
      },
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Patch(':rfqJobId/lines/:lineId')
  patchLine(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Param('lineId', { schema: uuid }) lineId: string,
    @Body({ schema: patchRfqLineSchema }) body: z.infer<typeof patchRfqLineSchema>,
  ) {
    return this.rfq.patchLineDecision(
      access.workspaceId,
      user.userId,
      rfqJobId,
      lineId,
      resolveAudience(access, body.audience),
      {
        quantity: body.quantity,
        selectedEntityId: body.selectedEntityId,
        exclude: body.exclude,
        note: body.note,
      },
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post(':rfqJobId/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
  ) {
    return this.rfq.cancel(
      access.workspaceId,
      user.userId,
      rfqJobId,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post(':rfqJobId/retry')
  @HttpCode(200)
  retry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Body({
      schema: z
        .object({
          includeUnmatched: z.boolean().optional(),
          lineIds: z.array(uuid).max(500).optional(),
        })
        .optional(),
    })
    body?: { includeUnmatched?: boolean; lineIds?: string[] },
  ) {
    return this.rfq.retryFailed(
      access.workspaceId,
      user.userId,
      rfqJobId,
      access.capabilities.includes('conversations.view_all'),
      body,
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get(':rfqJobId/export')
  async exportCsv(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('rfqJobId', { schema: uuid }) rfqJobId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
    @Res() reply: FastifyReply,
  ) {
    const audience = resolveAudience(access, query.audience);
    const { fileName, csv } = await this.rfq.exportCsv(
      access.workspaceId,
      rfqJobId,
      audience,
      actorScopeFromAccess(user.userId, access),
    );
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .send(csv);
  }
}
