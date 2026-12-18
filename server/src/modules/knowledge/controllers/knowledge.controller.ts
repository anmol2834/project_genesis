import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import { parseUploadChunkHeaders } from '../../../infrastructure/storage/chunked-upload.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { KNOWLEDGE_CATEGORIES, VISIBILITIES } from '../domain/categories.js';
import { KnowledgeCapabilityService } from '../services/knowledge-capability.service.js';
import { KnowledgeIndexService } from '../services/knowledge-index.service.js';
import { KnowledgeJobsService } from '../services/knowledge-jobs.service.js';
import { KnowledgePublicationService } from '../services/knowledge-publication.service.js';
import { KnowledgeReadService } from '../services/knowledge-read.service.js';
import { KnowledgeRemediationService } from '../services/knowledge-remediation.service.js';
import { KnowledgeRetrievalService } from '../services/knowledge-retrieval.service.js';
import { KnowledgeStagingService } from '../services/knowledge-staging.service.js';
import { KnowledgeUploadService } from '../services/knowledge-upload.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';

const uuid = z.string().uuid();
const category = z.enum(KNOWLEDGE_CATEGORIES);
const visibility = z.enum(VISIBILITIES);
const idemKey = z.string().trim().regex(/^[A-Za-z0-9_:-]{8,100}$/);
const revision = z.number().int().min(1);
const projection = z.enum(['buyer', 'internal']).default('buyer');

const grantSchema = z.object({
  categorySlug: category,
  fileName: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  visibility,
  idempotencyKey: idemKey,
  sourceId: uuid.optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
});

const listSchema = z.object({
  categorySlug: category.optional(),
  search: z.string().trim().max(120).optional(),
  status: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().trim().max(120).optional(),
});

const columnSchema = z.object({
  expectedRevision: revision,
  targetField: z.string().trim().max(80).nullable(),
  skipReason: z.string().trim().max(200).nullable().optional(),
  customFieldSpec: z
    .object({
      enabled: z.boolean(),
      fieldKey: z.string().trim().max(60),
      dataType: z.enum(['text', 'decimal', 'integer', 'unit', 'date', 'boolean']),
      unit: z.string().trim().max(30),
    })
    .optional(),
  reservationsDeducted: z.boolean().nullable().optional(),
});

const manualSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('service'),
    idempotencyKey: idemKey,
    serviceCode: z.string().trim().max(80),
    serviceName: z.string().trim().min(1).max(200),
    scopeSummary: z.string().trim().max(4000),
    exclusions: z.string().trim().max(4000).default(''),
    billingBasis: z.enum(['hourly', 'per_visit', 'fixed_milestone']),
    durationMinutes: z.number().int().min(1).max(100_000),
    serviceAreas: z.string().trim().max(1000),
    requiredSkill: z.string().trim().max(200).default(''),
    rateAmount: z.number().min(0).max(1e12).nullable(),
    rateExplicitZero: z.boolean().optional(),
    currency: z.string().trim().max(3),
    dailyCapacitySlots: z.number().int().min(0).max(100_000).nullable(),
    visibility,
  }),
  z.object({
    kind: z.literal('product'),
    idempotencyKey: idemKey,
    sku: z.string().trim().min(1).max(80),
    productName: z.string().trim().min(1).max(200),
    variant: z.string().trim().max(200).default(''),
    unit: z.string().trim().max(40).default('unit'),
    specsAndConditions: z.string().trim().max(4000).default(''),
    priceAmount: z.number().min(0).max(1e12).nullable(),
    currency: z.string().trim().max(3),
    onHandQty: z.number().min(0).max(1e12).nullable(),
    visibility,
  }),
  z.object({
    kind: z.literal('record'),
    idempotencyKey: idemKey,
    categorySlug: category,
    title: z.string().trim().min(1).max(300),
    summary: z.string().trim().max(8000),
    fields: z.record(z.string().max(80), z.string().max(20_000)),
    visibility,
    fieldVisibility: z.record(z.string().max(80), visibility).optional(),
  }),
]);

const requestIdOf = (request: FastifyRequest) => (typeof request.id === 'string' ? request.id : undefined);

/**
 * Derives authorized read projection from server-verified workspace capabilities.
 * Callers cannot escalate from buyer to internal without `knowledge.read_internal`.
 */
function authorizeProjection(access: WorkspaceAccess, requested: 'buyer' | 'internal'): 'buyer' | 'internal' {
  if (requested === 'internal' && !access.capabilities.includes('knowledge.read_internal')) {
    throw apiError(HttpStatus.FORBIDDEN, 'internal_projection_denied', 'Your role does not permit viewing internal-only records.');
  }
  return requested;
}

@ApiTags('knowledge')
@Controller({ path: 'workspaces/:workspaceId/knowledge', version: '1' })
export class KnowledgeController {
  constructor(
    @Inject(KnowledgeUploadService) private readonly uploads: KnowledgeUploadService,
    @Inject(KnowledgeStagingService) private readonly staging: KnowledgeStagingService,
    @Inject(KnowledgePublicationService) private readonly publication: KnowledgePublicationService,
    @Inject(KnowledgeReadService) private readonly read: KnowledgeReadService,
    @Inject(KnowledgeIndexService) private readonly index: KnowledgeIndexService,
    @Inject(KnowledgeCapabilityService) private readonly capabilities: KnowledgeCapabilityService,
    @Inject(KnowledgeRemediationService) private readonly remediation: KnowledgeRemediationService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  /* ------------------------------------------------------------ reads -- */

  /** Lightweight boolean unlock check usable by all roles (never returns source names or records). */
  @RequireWorkspace('knowledge.read')
  @Get('readiness')
  readiness(@CurrentWorkspace() access: WorkspaceAccess) {
    return this.read.readiness(access.workspaceId);
  }

  @RequireWorkspace('knowledge.manage')
  @Get('upload-limits')
  limits() {
    return this.uploads.limits();
  }

  @RequireWorkspace('knowledge.manage')
  @Get('overview')
  overview(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.read.overview(access.workspaceId, user.userId);
  }

  @RequireWorkspace('knowledge.manage')
  @Get('sources')
  sources(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.read.listSources(access.workspaceId, user.userId, query);
  }

  @RequireWorkspace('knowledge.manage')
  @Get('sources/:sourceId')
  source(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sourceId', { schema: uuid }) sourceId: string,
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.read.sourceDetail(access.workspaceId, user.userId, sourceId, query.page, query.pageSize, query.search);
  }

  @RequireWorkspace('knowledge.manage')
  @Get('imports/:importId')
  importRun(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Param('importId', { schema: uuid }) importId: string) {
    return this.staging.getView(access.workspaceId, user.userId, importId);
  }

  @RequireWorkspace('knowledge.manage')
  @Get('index-status')
  indexStatus(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.read.indexStatus(access.workspaceId, user.userId);
  }

  /* ---------------------------------------------------------- uploads -- */

  @RequireWorkspace('knowledge.import')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('uploads')
  grant(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Body({ schema: grantSchema }) body: z.infer<typeof grantSchema>, @Req() req: FastifyRequest) {
    return this.uploads.grant(access.workspaceId, user.userId, body, requestIdOf(req));
  }

  /** Raw bytes (application/octet-stream), limited by the upload grant (single-shot or chunked). */
  @RequireWorkspace('knowledge.import')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Put('uploads/:uploadId/content')
  receive(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('uploadId', { schema: uuid }) uploadId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const chunkMeta = parseUploadChunkHeaders(req.headers);
    return this.uploads.receive(access.workspaceId, user.userId, uploadId, body, chunkMeta);
  }

  @RequireWorkspace('knowledge.import')
  @Post('uploads/:uploadId/finalize')
  @HttpCode(200)
  finalize(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Param('uploadId', { schema: uuid }) uploadId: string, @Req() req: FastifyRequest) {
    return this.uploads.finalize(access.workspaceId, user.userId, uploadId, requestIdOf(req));
  }

  /* ----------------------------------------------------------- manual -- */

  @RequireWorkspace('knowledge.import')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('manual-entries')
  async manual(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Body({ schema: manualSchema }) body: z.infer<typeof manualSchema>, @Req() req: FastifyRequest) {
    const { idempotencyKey, ...payload } = body;
    const canPublish = access.capabilities.includes('knowledge.publish');
    const result = await this.publication.submitManual(access.workspaceId, user.userId, payload as never, canPublish, idempotencyKey, requestIdOf(req));
    const detail = await this.read.sourceDetail(access.workspaceId, user.userId, result.sourceId, 1, 1);
    return { ...result, source: detail.source, record: detail.records[0] ?? null };
  }

  /* ----------------------------------------------------------- review -- */

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/columns/:columnId')
  column(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Param('columnId', { schema: uuid }) columnId: string,
    @Body({ schema: columnSchema }) body: z.infer<typeof columnSchema>,
  ) {
    return this.staging.updateColumn(access.workspaceId, user.userId, importId, columnId, body);
  }

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/currency')
  currency(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Body({ schema: z.object({ expectedRevision: revision, currency: z.string().trim().min(3).max(3) }) }) body: { expectedRevision: number; currency: string },
  ) {
    return this.staging.setCurrency(access.workspaceId, user.userId, importId, body.expectedRevision, body.currency);
  }

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/sheets/:sheetId')
  sheet(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Param('sheetId', { schema: uuid }) sheetId: string,
    @Body({ schema: z.object({ expectedRevision: revision, categorySlug: category }) }) body: { expectedRevision: number; categorySlug: z.infer<typeof category> },
  ) {
    return this.staging.setRegionCategory(access.workspaceId, user.userId, importId, sheetId, body.expectedRevision, body.categorySlug);
  }

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/sheets/:sheetId/catalog-kind')
  sheetCatalogKind(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Param('sheetId', { schema: uuid }) sheetId: string,
    @Body({ schema: z.object({ expectedRevision: revision, catalogKind: z.enum(['product', 'service', 'mixed']) }) })
    body: { expectedRevision: number; catalogKind: 'product' | 'service' | 'mixed' },
  ) {
    return this.staging.setSheetCatalogKind(access.workspaceId, user.userId, importId, sheetId, body.expectedRevision, body.catalogKind);
  }

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/regions/:regionId')
  regionOutcome(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Param('regionId', { schema: uuid }) regionId: string,
    @Body({ schema: z.object({ expectedRevision: revision, outcome: z.enum(['awaiting_review', 'excluded']), reason: z.string().trim().max(300).optional() }) })
    body: { expectedRevision: number; outcome: 'awaiting_review' | 'excluded'; reason?: string },
  ) {
    return this.staging.setRegionOutcome(access.workspaceId, user.userId, importId, regionId, body.expectedRevision, body.outcome, body.reason);
  }

  @RequireWorkspace('knowledge.import')
  @Patch('imports/:importId/publish-mode')
  mode(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Body({ schema: z.object({ expectedRevision: revision, mode: z.enum(['incremental_merge', 'full_replacement']) }) }) body: { expectedRevision: number; mode: 'incremental_merge' | 'full_replacement' },
  ) {
    return this.staging.setPublishMode(access.workspaceId, user.userId, importId, body.expectedRevision, body.mode);
  }

  @RequireWorkspace('knowledge.import')
  @Post('imports/:importId/issues/:issueId/resolve')
  @HttpCode(200)
  resolve(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Param('issueId', { schema: uuid }) issueId: string,
    @Body({ schema: z.object({ expectedRevision: revision }) }) body: { expectedRevision: number },
  ) {
    return this.staging.resolveIssue(access.workspaceId, user.userId, importId, issueId, body.expectedRevision);
  }

  @RequireWorkspace('knowledge.import')
  @Post('imports/:importId/retry')
  @HttpCode(200)
  async retryImport(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
  ) {
    const view = await this.staging.retryImport(access.workspaceId, user.userId, importId);
    this.jobs.wake();
    return view;
  }

  /** Publishing approved data needs knowledge.publish (owner/admin). */
  @RequireWorkspace('knowledge.publish')
  @Post('imports/:importId/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('importId', { schema: uuid }) importId: string,
    @Body({ schema: z.object({ expectedRevision: revision, publishValidOnly: z.boolean().optional(), idempotencyKey: idemKey.optional() }) })
    body: { expectedRevision: number; publishValidOnly?: boolean; idempotencyKey?: string },
    @Req() req: FastifyRequest,
  ) {
    return this.publication.commit(access.workspaceId, user.userId, importId, body, requestIdOf(req));
  }

  /* ---------------------------------------------------------- sources -- */

  @RequireWorkspace('knowledge.import')
  @Post('sources/:sourceId/pin')
  @HttpCode(200)
  pin(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Param('sourceId', { schema: uuid }) sourceId: string) {
    return this.read.togglePin(access.workspaceId, user.userId, sourceId);
  }

  @RequireWorkspace('knowledge.publish')
  @Delete('sources/:sourceId')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Param('sourceId', { schema: uuid }) sourceId: string, @Req() req: FastifyRequest) {
    await this.index.revokeSource(access.workspaceId, user.userId, sourceId, requestIdOf(req));
  }

  /* ------------------------------------------------- operations / repair -- */

  @RequireWorkspace('knowledge.publish')
  @Post('reindex')
  @HttpCode(200)
  reindex(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: z.object({ repair: z.boolean().default(true), sourceId: uuid.optional(), force: z.boolean().optional() }) }) body: { repair: boolean; sourceId?: string; force?: boolean },
  ) {
    return this.index.reconcile(access.workspaceId, user.userId, body);
  }

  @RequireWorkspace('knowledge.publish')
  @Post('jobs/:jobId/replay')
  @HttpCode(200)
  async replay(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess, @Param('jobId', { schema: uuid }) jobId: string) {
    const ok = await this.database.withTenant(access.workspaceId, (tx) => this.jobs.replay(tx, access.workspaceId, jobId), { userId: user.userId });
    return { replayed: ok };
  }

  /** Read-only quality & index integrity audit for existing sources (§22). */
  @RequireWorkspace('knowledge.publish')
  @Get('admin/audit')
  auditSources(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ sourceId: uuid.optional() }) }) query: { sourceId?: string },
  ) {
    return this.remediation.auditWorkspace(access.workspaceId, user.userId, query);
  }

  /** Read-only dry-run remapping inspection for an existing source (§22). */
  @RequireWorkspace('knowledge.publish')
  @Get('admin/sources/:sourceId/dry-run')
  dryRunSource(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sourceId', { schema: uuid }) sourceId: string,
  ) {
    return this.remediation.dryRunRemap(access.workspaceId, user.userId, sourceId);
  }

  /** Schedules a shadow index generation without interrupting the active serving generation (§22). */
  @RequireWorkspace('knowledge.publish')
  @Post('admin/sources/:sourceId/shadow-reindex')
  @HttpCode(200)
  shadowReindexSource(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sourceId', { schema: uuid }) sourceId: string,
    @Req() req: FastifyRequest,
  ) {
    return this.remediation.shadowReindexSource(access.workspaceId, user.userId, sourceId, requestIdOf(req));
  }

  /** Rolls back a source's active generation to the last verified retained generation (§22). */
  @RequireWorkspace('knowledge.publish')
  @Post('admin/sources/:sourceId/rollback')
  @HttpCode(200)
  rollbackSourceGeneration(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sourceId', { schema: uuid }) sourceId: string,
    @Body({ schema: z.object({ targetGeneration: z.number().int().min(1).optional() }).default({}) }) body: { targetGeneration?: number },
    @Req() req: FastifyRequest,
  ) {
    return this.remediation.rollbackGeneration(access.workspaceId, user.userId, sourceId, body.targetGeneration, requestIdOf(req));
  }

  /* --------------------------------- retrieval readiness (verification) -- */

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/services-by-rate')
  servicesByRate(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        min: z.string().regex(/^\d+(\.\d+)?$/),
        max: z.string().regex(/^\d+(\.\d+)?$/),
        currency: z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED']).default('INR'),
        basis: z.enum(['hourly', 'per_visit', 'per_day', 'fixed_project', 'monthly_retainer', 'per_unit', 'per_sq_ft']).optional(),
        projection,
        cursor: z.string().max(400).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
    })
    query: { min: string; max: string; currency: 'INR'; basis?: 'hourly'; projection: 'buyer' | 'internal'; cursor?: string; limit?: number },
  ) {
    return this.retrieval.servicesByRate(access.workspaceId, { ...query, projection: authorizeProjection(access, query.projection) });
  }

  /** RFQ with many lines (up to 2,000) resolved in one call: codes, names, prices, stock. */
  @RequireWorkspace('knowledge.read')
  @Post('retrieval/bulk-lookup')
  @HttpCode(200)
  bulkLookup(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        projection,
        items: z
          .array(
            z.object({
              ref: z.string().trim().max(100).optional(),
              query: z.string().trim().min(1).max(200),
              quantity: z.string().regex(/^\d+(\.\d+)?$/).optional(),
            }),
          )
          .min(1)
          .max(2000),
      }),
    })
    body: { projection: 'buyer' | 'internal'; items: Array<{ ref?: string; query: string; quantity?: string }> },
  ) {
    return this.retrieval.bulkLookup(access.workspaceId, { ...body, projection: authorizeProjection(access, body.projection) });
  }

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/price')
  price(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        q: z.string().trim().min(1).max(200),
        quantity: z.string().regex(/^\d+(\.\d+)?$/).optional(),
        projection,
      }),
    })
    query: { q: string; quantity?: string; projection: 'buyer' | 'internal' },
  ) {
    return this.retrieval.priceOf(access.workspaceId, query.q, authorizeProjection(access, query.projection), {
      quantity: query.quantity,
    });
  }

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/variants')
  variants(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ familyId: uuid.optional(), family: z.string().trim().max(200).optional(), projection, cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }) })
    query: { familyId?: string; family?: string; projection: 'buyer' | 'internal'; cursor?: string; limit?: number },
  ) {
    return this.retrieval.variants(access.workspaceId, { ...query, projection: authorizeProjection(access, query.projection) });
  }

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/availability')
  availability(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ entityId: uuid.optional(), q: z.string().trim().max(200).optional(), quantity: z.string().regex(/^\d+(\.\d+)?$/), projection }) })
    query: { entityId?: string; q?: string; quantity: string; projection: 'buyer' | 'internal' },
  ) {
    return this.retrieval.availability(access.workspaceId, { entityId: query.entityId, query: query.q, quantity: query.quantity, projection: authorizeProjection(access, query.projection) });
  }

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/continuous-airborne')
  airborne(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ minMinutes: z.coerce.number().positive().optional(), q: z.string().trim().max(200).optional(), projection }) })
    query: { minMinutes?: number; q?: string; projection: 'buyer' | 'internal' },
  ) {
    return this.retrieval.continuousAirborne(access.workspaceId, { minMinutes: query.minMinutes, query: query.q, projection: authorizeProjection(access, query.projection) });
  }

  @RequireWorkspace('knowledge.read')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('retrieval/search')
  search(@CurrentWorkspace() access: WorkspaceAccess, @Query({ schema: z.object({ q: z.string().trim().min(1).max(500), projection, k: z.coerce.number().int().min(1).max(50).optional() }) }) query: { q: string; projection: 'buyer' | 'internal'; k?: number }) {
    return this.retrieval.search(access.workspaceId, { query: query.q, projection: authorizeProjection(access, query.projection), k: query.k });
  }

  @RequireWorkspace('knowledge.read')
  @Get('retrieval/evidence/:evidenceId')
  async evidence(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('evidenceId', { schema: uuid }) evidenceId: string,
    @Query({ schema: z.object({ projection }) }) query: { projection: 'buyer' | 'internal' },
  ) {
    const ev = await this.retrieval.getEvidenceById(access.workspaceId, evidenceId, authorizeProjection(access, query.projection));
    if (!ev) throw apiError(HttpStatus.NOT_FOUND, 'evidence_not_found', 'Evidence record not found or not accessible.');
    return ev;
  }

  @RequireWorkspace('knowledge.manage')
  @Get('capabilities/concepts')
  listCapabilityConcepts(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ reviewState: z.enum(['proposed', 'approved', 'rejected', 'deprecated']).optional(), q: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }) })
    query: { reviewState?: string; q?: string; limit?: number },
  ) {
    return this.capabilities.listConcepts(access.workspaceId, { reviewState: query.reviewState, query: query.q, limit: query.limit });
  }

  @RequireWorkspace('knowledge.publish')
  @Post('capabilities/concepts')
  upsertCapabilityConcept(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        conceptKey: z.string().trim().min(2).max(80),
        label: z.string().trim().min(2).max(160),
        task: z.string().trim().max(160).optional(),
        objectNoun: z.string().trim().max(160).optional(),
        definition: z.string().trim().max(600).optional(),
        language: z.string().trim().max(16).optional(),
        phrases: z.array(z.string().trim().min(1).max(160)).max(40).optional(),
        exclusions: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
        parentConceptId: uuid.nullable().optional(),
        reviewState: z.enum(['proposed', 'approved', 'rejected', 'deprecated']).optional(),
      }),
    })
    body: {
      conceptKey: string;
      label: string;
      task?: string;
      objectNoun?: string;
      definition?: string;
      language?: string;
      phrases?: string[];
      exclusions?: string[];
      parentConceptId?: string | null;
      reviewState?: 'proposed' | 'approved' | 'rejected' | 'deprecated';
    },
    @Req() req: FastifyRequest,
  ) {
    return this.capabilities.upsertConcept(access.workspaceId, user.userId, body, requestIdOf(req)).then((res) => {
      this.retrieval.invalidateWorkspaceCache(access.workspaceId);
      return res;
    });
  }

  @RequireWorkspace('knowledge.publish')
  @Post('capabilities/links')
  linkCapability(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        entityId: uuid,
        conceptId: uuid,
        role: z.enum(['complete_offering', 'complete_equipment', 'accessory', 'spare_part', 'installation_service', 'subscription', 'support_process', 'component']).optional(),
        polarity: z.enum(['supports', 'excludes', 'requires', 'conditional']).optional(),
        conditions: z.record(z.string(), z.unknown()).optional(),
        effectiveFrom: z.string().datetime().nullable().optional(),
        effectiveTo: z.string().datetime().nullable().optional(),
        evidenceId: uuid.nullable().optional(),
        reviewState: z.enum(['proposed', 'approved', 'rejected']).optional(),
      }),
    })
    body: {
      entityId: string;
      conceptId: string;
      role?: 'complete_offering' | 'complete_equipment' | 'accessory' | 'spare_part' | 'installation_service' | 'subscription' | 'support_process' | 'component';
      polarity?: 'supports' | 'excludes' | 'requires' | 'conditional';
      conditions?: Record<string, unknown>;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      evidenceId?: string | null;
      reviewState?: 'proposed' | 'approved' | 'rejected';
    },
    @Req() req: FastifyRequest,
  ) {
    return this.capabilities.linkEntityCapability(access.workspaceId, user.userId, body, requestIdOf(req)).then((res) => {
      this.retrieval.invalidateWorkspaceCache(access.workspaceId);
      return res;
    });
  }
}
