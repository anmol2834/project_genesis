import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { actorScopeFromAccess } from '../../conversations/thread-access.js';
import {
  audienceSchema,
  confirmDraftGenerationSchema,
  createLinkedDocumentSchema,
  createQuoteNoteSchema,
  createQuoteReviewSchema,
  issueDraftSchema,
  patchQuoteReviewSchema,
  prepareConfirmationSchema,
  quoteTemplateIdSchema,
  quoteTypedCommandSchema,
  reviseQuoteSchema,
} from '../dto/quotations.contracts.js';
import { BrandAssetsService } from '../services/brand-assets.service.js';
import { QuotationsService } from '../services/quotations.service.js';

const uuid = z.string().uuid();

function resolveAudience(access: WorkspaceAccess, requested: Projection): Projection {
  if (requested === 'internal' && !access.capabilities.includes('knowledge.read_internal')) {
    throw apiError(
      HttpStatus.FORBIDDEN,
      'internal_projection_denied',
      'Your role does not permit internal-scope quotation access.',
    );
  }
  return requested;
}

@ApiTags('quotations')
@Controller({ path: 'workspaces/:workspaceId/quotations', version: '1' })
export class QuotationsController {
  constructor(
    @Inject(QuotationsService) private readonly quotations: QuotationsService,
    @Inject(BrandAssetsService) private readonly brandAssets: BrandAssetsService,
  ) {}

  @RequireWorkspace('quotes.review')
  @Get('templates')
  listTemplates(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ audience: audienceSchema, reviewId: uuid.optional() }) })
    query: { audience: Projection; reviewId?: string },
  ) {
    return this.quotations.getTemplatesForReview(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query.reviewId,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('brand/logo')
  getSellerLogo(@CurrentWorkspace() access: WorkspaceAccess) {
    return this.brandAssets.resolveSellerLogo(access.workspaceId);
  }

  @RequireWorkspace('workspace.update')
  @Post('brand/logo')
  @HttpCode(201)
  async uploadSellerLogo(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Req() req: FastifyRequest,
  ) {
    const raw = req.body;
    let buf: Buffer;
    if (Buffer.isBuffer(raw)) {
      buf = raw;
    } else if (raw && typeof raw === 'object' && 'dataBase64' in raw && typeof (raw as { dataBase64: unknown }).dataBase64 === 'string') {
      buf = Buffer.from((raw as { dataBase64: string }).dataBase64, 'base64');
    } else {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_logo_payload', 'Provide raw image bytes or { dataBase64 }.');
    }
    return this.brandAssets.uploadSellerLogo(access.workspaceId, user.userId, buf, String(req.id));
  }

  @RequireWorkspace('workspace.update')
  @Delete('brand/logo')
  removeSellerLogo(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Req() req: FastifyRequest,
  ) {
    return this.brandAssets.removeActiveSellerLogo(access.workspaceId, user.userId, String(req.id));
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews')
  @HttpCode(201)
  createReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: createQuoteReviewSchema }) body: z.infer<typeof createQuoteReviewSchema>,
  ) {
    return this.quotations.createReview(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews')
  listReviews(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ audience: audienceSchema, limit: z.coerce.number().int().min(1).max(100).optional() }) })
    query: { audience: Projection; limit?: number },
  ) {
    return this.quotations.listReviews(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query.limit,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId')
  getReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.getReview(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Patch('reviews/:reviewId')
  patchReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: patchQuoteReviewSchema }) body: z.infer<typeof patchQuoteReviewSchema>,
  ) {
    return this.quotations.patchReview(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.generate_draft')
  @Post('reviews/:reviewId/prepare-confirmation')
  @HttpCode(200)
  prepareConfirmation(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: prepareConfirmationSchema }) body: z.infer<typeof prepareConfirmationSchema>,
  ) {
    return this.quotations.prepareConfirmation(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.generate_draft')
  @Post('reviews/:reviewId/confirm-draft')
  @HttpCode(201)
  confirmDraft(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: confirmDraftGenerationSchema }) body: z.infer<typeof confirmDraftGenerationSchema>,
  ) {
    return this.quotations.confirmDraftGeneration(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('library')
  listLibrary(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        q: z.string().max(300).optional(),
        threadId: uuid.optional(),
        rfqJobId: uuid.optional(),
        approvalStatus: z.string().max(40).optional(),
        linkedToRfq: z.enum(['all', 'rfq_only', 'direct_only']).optional(),
        dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
    })
    query: {
      audience: Projection;
      q?: string;
      threadId?: string;
      rfqJobId?: string;
      approvalStatus?: string;
      linkedToRfq?: 'all' | 'rfq_only' | 'direct_only';
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
    },
  ) {
    return this.quotations.listLibrary(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('drafts')
  listDrafts(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ audience: audienceSchema, limit: z.coerce.number().int().min(1).max(100).optional() }) })
    query: { audience: Projection; limit?: number },
  ) {
    return this.quotations.listDrafts(
      access.workspaceId,
      resolveAudience(access, query.audience),
      query.limit,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('drafts/:draftId')
  getDraft(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.getDraft(
      access.workspaceId,
      draftId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId/preview')
  previewReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        templateId: quoteTemplateIdSchema.optional(),
      }),
    })
    query: { audience: Projection; templateId?: z.infer<typeof quoteTemplateIdSchema> },
  ) {
    return this.quotations.renderReviewPreviewHtml(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      query.templateId,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('drafts/:draftId/status')
  getDraftPdfStatus(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.getDraftPdfStatus(
      access.workspaceId,
      draftId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('drafts/:draftId/retry-pdf')
  @HttpCode(200)
  retryDraftPdf(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.retryDraftPdf(
      access.workspaceId,
      user.userId,
      draftId,
      resolveAudience(access, query.audience),
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('drafts/:draftId/pdf')
  async exportDraftPdf(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
    @Res() reply: FastifyReply,
  ) {
    const { fileName, pdf } = await this.quotations.exportDraftPdf(
      access.workspaceId,
      user.userId,
      draftId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .send(pdf);
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews/:reviewId/command')
  @HttpCode(200)
  applyCommand(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: quoteTypedCommandSchema }) body: z.infer<typeof quoteTypedCommandSchema>,
  ) {
    return this.quotations.applyTypedCommand(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews/:reviewId/revise')
  @HttpCode(201)
  reviseReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: reviseQuoteSchema }) body: z.infer<typeof reviseQuoteSchema>,
  ) {
    return this.quotations.reviseReview(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId/compare')
  compareVersions(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.compareVersions(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId/notes')
  listNotes(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.listNotes(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews/:reviewId/notes')
  @HttpCode(201)
  addNote(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: createQuoteNoteSchema }) body: z.infer<typeof createQuoteNoteSchema>,
  ) {
    return this.quotations.addNote(
      access.workspaceId,
      user.userId,
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId/documents')
  listLinkedDocuments(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.listLinkedDocuments(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews/:reviewId/documents')
  @HttpCode(201)
  addLinkedDocument(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({ schema: createLinkedDocumentSchema }) body: z.infer<typeof createLinkedDocumentSchema>,
  ) {
    return this.quotations.addLinkedDocument(
      access.workspaceId,
      user.userId,
      reviewId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('quotes.generate_draft')
  @Post('drafts/:draftId/issue')
  @HttpCode(200)
  issueDraft(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Body({ schema: issueDraftSchema }) body: z.infer<typeof issueDraftSchema>,
  ) {
    return this.quotations.issueDraft(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      draftId,
      body,
      {
        canApproveQuotes: access.capabilities.includes('quotes.approve'),
        canViewAll: access.capabilities.includes('conversations.view_all'),
      },
    );
  }
}
