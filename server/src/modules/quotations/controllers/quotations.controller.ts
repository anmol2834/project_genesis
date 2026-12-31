import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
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
import {
  missingCompanyUpdatesSchema,
  WorkspaceTemplateService,
} from '../services/workspace-template.service.js';
import type { QuoteTemplateId } from '../templates/quote-document.model.js';
import { workspaceQuoteTemplateInputSchema } from '../templates/custom-template-schema.js';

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
    @Inject(WorkspaceTemplateService) private readonly workspaceTemplates: WorkspaceTemplateService,
  ) {}

  /* ------------------- Workspace Template Gallery & Studio ------------- */

  @RequireWorkspace('quotes.review')
  @Get('template-catalog')
  listTemplateCatalog(
    @Query({
      schema: z.object({
        category: z.enum(['product', 'service']).optional(),
        style: z.string().max(40).optional(),
        color: z.string().max(40).optional(),
        q: z.string().max(120).optional(),
        offset: z.coerce.number().int().min(0).max(500).optional(),
        limit: z.coerce.number().int().min(1).max(40).optional(),
      }),
    })
    query: {
      category?: 'product' | 'service';
      style?: string;
      color?: string;
      q?: string;
      offset?: number;
      limit?: number;
    },
  ) {
    return this.workspaceTemplates.listCatalogPage(query);
  }

  @RequireWorkspace('quotes.review')
  @Get('template-catalog/:presetId')
  getTemplateCatalogPreset(
    @Param('presetId', { schema: z.string().trim().min(3).max(64) }) presetId: string,
  ) {
    return this.workspaceTemplates.getCatalogPreset(presetId);
  }

  @RequireWorkspace('quotes.review')
  @Get('workspace-template')
  getWorkspaceTemplateState(@CurrentWorkspace() access: WorkspaceAccess) {
    return this.workspaceTemplates.getWorkspaceTemplateState(access.workspaceId);
  }

  @RequireWorkspace('quotes.review')
  @Post('workspace-template/select')
  @HttpCode(200)
  selectWorkspaceTemplatePreset(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: z.object({ presetId: z.string().trim().min(3).max(64) }) }) body: { presetId: string },
    @Req() req: FastifyRequest,
  ) {
    return this.workspaceTemplates.selectPreset(access.workspaceId, user.userId, body.presetId, String(req.id));
  }

  @RequireWorkspace('quotes.review')
  @Put('workspace-template')
  saveWorkspaceCustomTemplate(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        schema: workspaceQuoteTemplateInputSchema,
        missingCompanyUpdates: missingCompanyUpdatesSchema,
      }),
    })
    body: {
      schema: z.infer<typeof workspaceQuoteTemplateInputSchema>;
      missingCompanyUpdates?: z.infer<typeof missingCompanyUpdatesSchema>;
    },
    @Req() req: FastifyRequest,
  ) {
    return this.workspaceTemplates.saveCustomTemplate(
      access.workspaceId,
      user.userId,
      body.schema,
      body.missingCompanyUpdates,
      String(req.id),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('workspace-template/preview')
  @HttpCode(200)
  renderWorkspaceTemplateDemoPreview(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        presetId: z.string().trim().min(3).max(64).optional(),
        customSchema: workspaceQuoteTemplateInputSchema.optional(),
        companyPreviewOverrides: missingCompanyUpdatesSchema,
      }),
    })
    body: {
      presetId?: string;
      customSchema?: z.infer<typeof workspaceQuoteTemplateInputSchema>;
      companyPreviewOverrides?: z.infer<typeof missingCompanyUpdatesSchema>;
    },
  ) {
    return this.workspaceTemplates.renderDemoHtml(access.workspaceId, body);
  }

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

  @RequireWorkspace('quotes.review')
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

  @RequireWorkspace('quotes.review')
  @Delete('brand/logo')
  removeSellerLogo(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Req() req: FastifyRequest,
  ) {
    return this.brandAssets.removeActiveSellerLogo(access.workspaceId, user.userId, String(req.id));
  }

  @RequireWorkspace('quotes.review')
  @Get('brand/signature')
  getSellerSignature(@CurrentWorkspace() access: WorkspaceAccess) {
    return this.brandAssets.resolveSellerSignature(access.workspaceId);
  }

  @RequireWorkspace('quotes.review')
  @Post('brand/signature')
  @HttpCode(201)
  async uploadSellerSignature(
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
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_signature_payload', 'Provide raw image bytes or { dataBase64 }.');
    }
    return this.brandAssets.uploadSellerSignature(access.workspaceId, user.userId, buf, String(req.id));
  }

  @RequireWorkspace('quotes.review')
  @Delete('brand/signature')
  removeSellerSignature(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Req() req: FastifyRequest,
  ) {
    return this.brandAssets.removeActiveSellerSignature(access.workspaceId, user.userId, String(req.id));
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
  async getReview(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    const rev = await this.quotations.getReview(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
    return {
      ...rev,
      canManageAdminFields:
        access.capabilities.includes('workspace.update') || access.capabilities.includes('tax.manage'),
    };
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
      {
        canManageAdminFields:
          access.capabilities.includes('workspace.update') || access.capabilities.includes('tax.manage'),
      },
    );
  }

  @RequireWorkspace('quotes.review')
  @Get('reviews/:reviewId/revisions')
  getReviewRevisions(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.getRevisionHistory(
      access.workspaceId,
      reviewId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('reviews/:reviewId/undo')
  @HttpCode(200)
  undoReviewRevision(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('reviewId', { schema: uuid }) reviewId: string,
    @Body({
      schema: z.object({
        expectedRevision: z.number().int().min(1),
        audience: audienceSchema,
      }),
    })
    body: { expectedRevision: number; audience: Projection },
  ) {
    return this.quotations.undoLastRevision(
      access.workspaceId,
      user.userId,
      resolveAudience(access, body.audience),
      reviewId,
      body.expectedRevision,
      access.capabilities.includes('conversations.view_all'),
      {
        canManageAdminFields:
          access.capabilities.includes('workspace.update') || access.capabilities.includes('tax.manage'),
      },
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
      query.templateId as QuoteTemplateId | undefined,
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
  @Get('drafts/:draftId/pdf-layout')
  inspectDraftPdfLayout(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Projection },
  ) {
    return this.quotations.inspectDraftPdfLayout(
      access.workspaceId,
      user.userId,
      draftId,
      resolveAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('drafts/:draftId/direct-pdf-edit')
  @HttpCode(200)
  directEditDraftPdf(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('draftId', { schema: uuid }) draftId: string,
    @Body({
      schema: z.object({
        audience: audienceSchema,
        instruction: z.string().trim().min(2).max(2000).optional(),
        edits: z
          .array(
            z.object({
              mode: z.enum(['relative_to_label', 'table_cell', 'exact_text', 'bbox']).optional(),
              page: z.number().int().min(1).max(100).optional(),
              anchorLabel: z.string().trim().max(200).optional(),
              direction: z.enum(['right', 'below', 'auto']).optional(),
              rowAnchor: z.string().trim().max(200).optional(),
              columnHeader: z.string().trim().max(120).optional(),
              matchText: z.string().trim().max(300).optional(),
              bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
              replacementText: z.string().trim().max(500),
              fontSize: z.number().min(5).max(72).optional(),
              colorHex: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(),
              align: z.enum(['left', 'center', 'right']).optional(),
            }),
          )
          .max(40)
          .optional(),
      }),
    })
    body: {
      audience: Projection;
      instruction?: string;
      edits?: Array<{
        mode?: 'relative_to_label' | 'table_cell' | 'exact_text' | 'bbox';
        page?: number;
        anchorLabel?: string;
        direction?: 'right' | 'below' | 'auto';
        rowAnchor?: string;
        columnHeader?: string;
        matchText?: string;
        bbox?: [number, number, number, number];
        replacementText: string;
        fontSize?: number;
        colorHex?: string;
        align?: 'left' | 'center' | 'right';
      }>;
    },
  ) {
    return this.quotations.directEditDraftPdf(
      access.workspaceId,
      user.userId,
      draftId,
      resolveAudience(access, body.audience),
      {
        instruction: body.instruction,
        edits: body.edits,
      },
      actorScopeFromAccess(user.userId, access),
    );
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
      {
        canManageAdminFields:
          access.capabilities.includes('workspace.update') || access.capabilities.includes('tax.manage'),
      },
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
