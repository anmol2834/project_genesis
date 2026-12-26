/**
 * Durable, resumable RFQ batch execution engine.
 *
 * Architecture:
 *  - Inventories and persists every input line in `rfq_lines` and per-line
 *    verdicts in `rfq_line_results`.
 *  - Enqueues a durable `process_rfq` job on `KnowledgeJobsService` in the same
 *    transaction as job creation (transactional outbox).
 *  - Bulk-joins exact identifiers and aliases first, then resolves ALL remaining
 *    rows in 500-row batched waves (no first-500 silent truncation!), and runs
 *    grouped capability + lexical/semantic discovery for descriptive lines while
 *    keeping distinct line IDs, quantities, and price tiers.
 *  - Supports checkpoints, worker restart recovery, cancellation, retry of failed
 *    lines with clean revision increments, paginated ledger reads, and
 *    formula-injection-safe CSV export with reauthorization.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { SpanRecorder } from '../../../common/utils/request-telemetry.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, redact, slices, uuidArray } from '../../knowledge/knowledge.db.js';
import { normalizeText } from '../../knowledge/domain/values.js';
import { type KnowledgeJob, KnowledgeJobsService } from '../../knowledge/services/knowledge-jobs.service.js';
import {
  analyzeRequestedDemand,
  verifyCandidateRelevance,
} from '../../knowledge/domain/relevance-verifier.js';
import {
  KnowledgeRetrievalService,
  normalizeIdentifierCode,
  type Projection,
} from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  evaluateStockFulfillment,
  formatStockShortfallPrompt,
  selectEligiblePriceObservations,
} from '../../pricing/dto/pricing.contracts.js';
import { ConversationAttachmentService } from '../../conversations/services/conversation-attachment.service.js';
import type { ConversationActorScope } from '../../conversations/dto/conversation.contracts.js';
import { assertConversationThreadAccess } from '../../conversations/thread-access.js';
import { parseCommercialSearchQuery, evaluateCommercialSearch } from '../../conversations/commercial-file-search.js';
import {
  coerceRfqDocumentIntelligence,
  mergeRfqDocumentIntelligences,
  type RfqDocumentIntelligence,
} from '../rfq-document-intelligence.js';
import { type ParsedRfqLine, RfqParserService, type RfqSourceManifest } from './rfq-parser.service.js';

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

/**
 * Inspects parser-recorded uncertainty / safety flags on an RFQ line so ambiguous
 * quantities, missing formula values, shared row totals, or low-confidence OCR
 * digits can NEVER be silently marked 'verified' without human confirmation.
 */
function collectParserConfirmationBlockers(conditions: Record<string, unknown> | null | undefined): {
  missingCodes: string[];
  actionNote: string | null;
} {
  if (!conditions || typeof conditions !== 'object') {
    return { missingCodes: [], actionNote: null };
  }
  const missingCodes: string[] = [];
  const notes: string[] = [];
  if (conditions.staleOrMissingFormula) {
    missingCodes.push('formula_value_unverified');
    notes.push('Spreadsheet formula cell had no cached value — confirm exact quantity/rate');
  }
  if (conditions.ocrAmbiguous) {
    missingCodes.push('ocr_digit_verification');
    notes.push('Low-confidence OCR digits — verify item code and quantity against source image');
  }
  if (conditions.needsAllocation) {
    missingCodes.push('shared_quantity_allocation');
    const shared = typeof conditions.sharedRowQuantity === 'string' ? conditions.sharedRowQuantity : '';
    notes.push(
      shared
        ? `Shared row quantity (${shared}) spans multiple items — allocate exact quantity per line`
        : 'Shared row quantity spans multiple items — allocate exact quantity per line',
    );
  }
  if (typeof conditions.unparsedQuantityRaw === 'string' && conditions.unparsedQuantityRaw.trim()) {
    missingCodes.push('quantity_confirmation_required');
    notes.push(`Confirm exact numeric quantity (source stated "${conditions.unparsedQuantityRaw.trim()}")`);
  }
  if (conditions.needsHumanReview && missingCodes.length === 0) {
    missingCodes.push('human_verification_required');
    notes.push('Verify extracted line details before quoting');
  }
  return { missingCodes, actionNote: notes.length > 0 ? notes.join('; ') : null };
}

/** Neutralizes Excel/Sheets CSV formula injection (=, +, -, @, TAB, CR) before RFC-4180 quoting. */
export function sanitizeCsvCell(value: unknown): string {
  const str =
    value === null || value === undefined
      ? ''
      : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : JSON.stringify(value);
  const safe = FORMULA_TRIGGER_RE.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

@Injectable()
export class RfqService {
  private readonly logger = new Logger(RfqService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConversationAttachmentService) private readonly attachments: ConversationAttachmentService,
    @Inject(RfqParserService) private readonly parser: RfqParserService,
    @Inject(KnowledgeRetrievalService) private readonly retrieval: KnowledgeRetrievalService,
    @Inject(KnowledgeJobsService) private readonly jobs: KnowledgeJobsService,
  ) {}

  /**
   * Read-only inspection of attached files for summary / Q&A requests
   * ("summarize this file in 3 lines") WITHOUT queuing or mutating RFQ jobs.
   */
  async inspectAttachmentsForSummary(
    workspaceId: string,
    userId: string | null,
    attachmentIds: string[],
  ): Promise<{
    files: Array<{
      attachmentId: string;
      fileName: string;
      format: string;
      totalRegions: number;
      lineCount: number;
      previewLines: string[];
      warnings: string[];
      unreadableCount: number;
    }>;
  }> {
    const uniqueIds = [...new Set(attachmentIds)];
    if (uniqueIds.length === 0) return { files: [] };

    if (userId) {
      const attOwners = await this.database.withTenant(workspaceId, (tx) =>
        q<{ id: string; uploaded_by: string | null }>(
          tx,
          sql`SELECT id, uploaded_by FROM conversation_attachments
              WHERE workspace_id = ${workspaceId} AND id = ANY(${uuidArray(uniqueIds)})`,
        ),
      );
      if (attOwners.some((a) => a.uploaded_by && a.uploaded_by !== userId)) {
        throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'One or more attachment IDs are not accessible.');
      }
    }

    const files: Array<{
      attachmentId: string;
      fileName: string;
      format: string;
      totalRegions: number;
      lineCount: number;
      previewLines: string[];
      warnings: string[];
      unreadableCount: number;
    }> = [];

    for (const attId of uniqueIds.slice(0, 5)) {
      try {
        const { record, buffer } = await this.attachments.readAttachmentBytes(workspaceId, attId);
        const parsed = await this.parser.parseAttachment(record.fileName, record.format, buffer);
        const previewLines = parsed.lines
          .slice(0, 5)
          .map((l) => {
            const parts = [l.extractedCode, l.extractedDescription, l.quantity ? `Qty: ${l.quantity}` : null].filter(Boolean);
            return parts.join(' — ').slice(0, 140);
          })
          .filter(Boolean);
        files.push({
          attachmentId: record.id,
          fileName: record.fileName,
          format: record.format,
          totalRegions: parsed.manifest.totalRegions,
          lineCount: parsed.lines.length,
          previewLines,
          warnings: parsed.manifest.warnings,
          unreadableCount: parsed.manifest.unreadableRegions.length,
        });
      } catch (err) {
        files.push({
          attachmentId: attId,
          fileName: `attachment-${files.length + 1}`,
          format: 'unknown',
          totalRegions: 0,
          lineCount: 0,
          previewLines: [],
          warnings: [err instanceof Error ? err.message : 'Unable to parse attachment'],
          unreadableCount: 1,
        });
      }
    }

    return { files };
  }

  /** Backward-compatible single-attachment entry point delegating to multi-file intake. */
  async createFromAttachment(
    workspaceId: string,
    userId: string | null,
    input: {
      attachmentId: string;
      threadId?: string | null;
      turnId?: string | null;
      effectiveAudience: Projection;
      idempotencyKey: string;
    },
    requestId?: string,
  ) {
    return this.createFromAttachments(
      workspaceId,
      userId,
      {
        attachmentIds: [input.attachmentId],
        threadId: input.threadId,
        turnId: input.turnId,
        effectiveAudience: input.effectiveAudience,
        idempotencyKey: input.idempotencyKey,
      },
      requestId,
    );
  }

  /**
   * Durable multi-file RFQ intake batch (Section 6 & Gate A08).
   * Parses each attachment independently so a corrupt/damaged file produces a
   * visible failure entry without discarding the successful files in the batch.
   */
  async createFromAttachments(
    workspaceId: string,
    userId: string | null,
    input: {
      attachmentIds: string[];
      threadId?: string | null;
      turnId?: string | null;
      effectiveAudience: Projection;
      idempotencyKey: string;
      /**
       * When true, validates attachment ownership & readiness and enqueues the durable
       * worker job immediately without blocking the request on S3 download / parsing / OCR.
       */
      asyncExtract?: boolean;
      /** Whole-message commercial facts accompanying an RFQ upload (buyer name, contact, phone, email, freight, etc.). */
      messageFacts?: {
        buyerName?: string | null;
        buyerContactName?: string | null;
        buyerPhone?: string | null;
        buyerEmail?: string | null;
        buyerAddress?: string | null;
        buyerTaxId?: string | null;
        freightCharge?: {
          mode: 'included' | 'chargeable' | 'waived' | 'inapplicable' | 'unresolved';
          amount?: string | null;
          currency?: string | null;
          taxable?: boolean;
          payer?: 'buyer' | 'seller';
        } | null;
        paymentTerms?: string | null;
        discountPct?: number | null;
        quoteRequested?: boolean;
      };
    },
    requestId?: string,
    canViewAll = false,
  ) {
    const uniqueAttachmentIds = [...new Set(input.attachmentIds)];
    if (uniqueAttachmentIds.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, 'no_rfq_attachments', 'At least one attachmentId is required.');
    }

    if (input.threadId && userId) {
      await assertConversationThreadAccess(this.database, workspaceId, input.threadId, { userId, canViewAll }, 'write');
    }

    const requestHash = createHash('sha256')
      .update(JSON.stringify([uniqueAttachmentIds, input.threadId ?? null, input.effectiveAudience]))
      .digest('hex');

    // Check idempotency first before reading/parsing bytes
    const existing = await this.database.withTenant(workspaceId, (tx) =>
      one<{ id: string; created_by: string | null; request_hash: string; status: string; total_lines: number }>(
        tx,
        sql`SELECT id, created_by, request_hash, status, total_lines FROM rfq_jobs
            WHERE workspace_id = ${workspaceId} AND idempotency_key = ${input.idempotencyKey}`,
      ),
    );
    if (existing) {
      if (userId && existing.created_by && existing.created_by !== userId) {
        throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'RFQ key belongs to another user.');
      }
      if (existing.request_hash !== requestHash) {
        throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'RFQ key was already used for a different request.');
      }
      return this.getJob(
        workspaceId,
        existing.id,
        input.effectiveAudience,
        userId ? { userId, canViewAll } : undefined,
      );
    }

    if (userId) {
      const attOwners = await this.database.withTenant(workspaceId, (tx) =>
        q<{ id: string; uploaded_by: string | null; file_name: string; format: string; status: string }>(
          tx,
          sql`SELECT id, uploaded_by, file_name, format, status FROM conversation_attachments
              WHERE workspace_id = ${workspaceId} AND id = ANY(${uuidArray(uniqueAttachmentIds)})`,
        ),
      );
      if (attOwners.some((a) => a.uploaded_by && a.uploaded_by !== userId)) {
        throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'One or more attachment IDs are not accessible.');
      }
      if (input.asyncExtract) {
        if (attOwners.length !== uniqueAttachmentIds.length) {
          throw apiError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'One or more attachment IDs were not found.');
        }
        const notReady = attOwners.find((a) => a.status !== 'ready');
        if (notReady) {
          throw apiError(
            HttpStatus.CONFLICT,
            'attachment_not_ready',
            `Attachment "${notReady.file_name}" is not finalized yet (status: ${notReady.status}).`,
          );
        }
        const byId = new Map(attOwners.map((a) => [a.id, a]));
        const rfqJobId = randomUUID();
        const pendingManifest = {
          filesCount: uniqueAttachmentIds.length,
          asyncExtractPending: true,
          pendingAttachmentIds: uniqueAttachmentIds,
          files: uniqueAttachmentIds.map((attId) => {
            const rec = byId.get(attId)!;
            return {
              attachmentId: attId,
              fileName: rec.file_name,
              format: rec.format,
              status: 'queued',
              linesCount: 0,
              unreadableCount: 0,
              ocrStatus: 'not_needed',
              errorMessage: null,
            };
          }),
          totalRegions: 0,
          unreadableRegions: [],
          extractedLineCount: 0,
          warnings: [],
          ...(input.messageFacts ? { messageFacts: input.messageFacts } : {}),
        };

        await this.database.withTenant(
          workspaceId,
          async (tx) => {
            const revRow = await one<{ fp: string }>(
              tx,
              sql`SELECT concat_ws(':', count(*), COALESCE(max(active_generation), 0)) AS fp
                  FROM knowledge_sources WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL`,
            );
            await tx.execute(sql`
              INSERT INTO rfq_jobs (
                id, workspace_id, thread_id, turn_id, attachment_id, created_by, effective_audience,
                status, catalogue_revision, total_regions, total_lines, manifest, idempotency_key, request_hash
              ) VALUES (
                ${rfqJobId}, ${workspaceId}, ${input.threadId ?? null}, ${input.turnId ?? null}, ${uniqueAttachmentIds[0]},
                ${userId}, ${input.effectiveAudience}, 'queued', ${revRow?.fp ?? '0:0'},
                0, 0, ${jsonb(pendingManifest)}, ${input.idempotencyKey}, ${requestHash}
              )`);

            await this.jobs.enqueue(tx, {
              workspaceId,
              kind: 'process_rfq',
              refId: rfqJobId,
              dedupeKey: `rfq:${rfqJobId}:v1`,
              payload: { rfqJobId, revision: 1, needsExtraction: true, attachmentIds: uniqueAttachmentIds },
            });

            await audit(tx, {
              workspaceId,
              userId,
              action: 'rfq.job.created',
              targetType: 'rfq_job',
              targetId: rfqJobId,
              metadata: {
                filesCount: uniqueAttachmentIds.length,
                asyncExtract: true,
              },
              requestId,
            });
          },
          { userId },
        );

        this.jobs.wake();
        return this.getJob(workspaceId, rfqJobId, input.effectiveAudience, { userId, canViewAll });
      }
    }

    // Parse every attachment independently; preserve successful files even if one file is damaged/corrupt!
    const attachmentManifests: Array<{
      attachmentId: string;
      ordinal: number;
      fileName: string;
      format: string;
      fileHash: string;
      status: 'parsed' | 'partial' | 'failed';
      regionsCount: number;
      linesCount: number;
      unreadableCount: number;
      ocrStatus: RfqSourceManifest['ocrStatus'];
      errorMessage: string | null;
      manifest: Record<string, unknown>;
    }> = [];
    const combinedLines: Array<ParsedRfqLine & { attachmentId: string; fileName: string }> = [];
    const allUnreadableRegions: Array<{ key: string; fileName: string; page: number | null; reason: string }> = [];
    const allWarnings: string[] = [];
    let totalRegions = 0;

    for (let idx = 0; idx < uniqueAttachmentIds.length; idx += 1) {
      const attId = uniqueAttachmentIds[idx];
      let fetchedName = `attachment-${idx + 1}`;
      try {
        const { record, buffer } = await this.attachments.readAttachmentBytes(workspaceId, attId);
        fetchedName = record.fileName;
        const parsed = await this.parser.parseAttachment(record.fileName, record.format, buffer);
        await this.attachments.saveParsedManifest(workspaceId, record.id, parsed.manifest as unknown as Record<string, unknown>);
        totalRegions += parsed.manifest.totalRegions;
        for (const ur of parsed.manifest.unreadableRegions) {
          allUnreadableRegions.push({ ...ur, fileName: record.fileName });
        }
        allWarnings.push(...parsed.manifest.warnings.map((w) => `${record.fileName}: ${w}`));
        const fileStatus: 'parsed' | 'partial' =
          parsed.manifest.unreadableRegions.length > 0 ? 'partial' : 'parsed';

        attachmentManifests.push({
          attachmentId: record.id,
          ordinal: idx + 1,
          fileName: record.fileName,
          format: record.format,
          fileHash: parsed.manifest.fileHash,
          status: fileStatus,
          regionsCount: parsed.manifest.totalRegions,
          linesCount: parsed.lines.length,
          unreadableCount: parsed.manifest.unreadableRegions.length,
          ocrStatus: parsed.manifest.ocrStatus,
          errorMessage: null,
          manifest: parsed.manifest as unknown as Record<string, unknown>,
        });

        for (const line of parsed.lines) {
          combinedLines.push({
            ...line,
            lineOrdinal: combinedLines.length + 1,
            lineKey: uniqueAttachmentIds.length > 1 ? `f${idx + 1}:${line.lineKey}` : line.lineKey,
            attachmentId: record.id,
            fileName: record.fileName,
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Failed to parse attachment';
        allWarnings.push(`Attachment ${attId}: ${errMsg}`);
        attachmentManifests.push({
          attachmentId: attId,
          ordinal: idx + 1,
          fileName: fetchedName,
          format: 'unknown',
          fileHash: '',
          status: 'failed',
          regionsCount: 0,
          linesCount: 0,
          unreadableCount: 1,
          ocrStatus: 'failed',
          errorMessage: errMsg,
          manifest: { error: errMsg },
        });
      }
    }

    const docIntelligences = attachmentManifests
      .map((f) => (f.manifest as { documentIntelligence?: RfqDocumentIntelligence }).documentIntelligence)
      .filter((d): d is RfqDocumentIntelligence => Boolean(d));
    const mergedIntelligence = mergeRfqDocumentIntelligences(
      docIntelligences,
      attachmentManifests.map((f) => f.fileName),
      combinedLines.length,
    );

    const batchManifest = {
      filesCount: uniqueAttachmentIds.length,
      files: attachmentManifests.map((f) => ({
        attachmentId: f.attachmentId,
        fileName: f.fileName,
        format: f.format,
        status: f.status,
        linesCount: f.linesCount,
        unreadableCount: f.unreadableCount,
        ocrStatus: f.ocrStatus,
        errorMessage: f.errorMessage,
      })),
      totalRegions,
      unreadableRegions: allUnreadableRegions,
      extractedLineCount: combinedLines.length,
      warnings: allWarnings,
      documentIntelligence: mergedIntelligence,
      ...(input.messageFacts ? { messageFacts: input.messageFacts } : {}),
    };

    const rfqJobId = randomUUID();
    await this.database.withTenant(
      workspaceId,
      async (tx) => {
        const revRow = await one<{ fp: string }>(
          tx,
          sql`SELECT concat_ws(':', count(*), COALESCE(max(active_generation), 0)) AS fp
              FROM knowledge_sources WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL`,
        );
        await tx.execute(sql`
          INSERT INTO rfq_jobs (
            id, workspace_id, thread_id, turn_id, attachment_id, created_by, effective_audience,
            status, catalogue_revision, total_regions, total_lines, manifest, idempotency_key, request_hash
          ) VALUES (
            ${rfqJobId}, ${workspaceId}, ${input.threadId ?? null}, ${input.turnId ?? null}, ${uniqueAttachmentIds[0]},
            ${userId}, ${input.effectiveAudience}, 'queued', ${revRow?.fp ?? '0:0'},
            ${totalRegions}, ${combinedLines.length}, ${jsonb(batchManifest)},
            ${input.idempotencyKey}, ${requestHash}
          )`);

        for (const fm of attachmentManifests) {
          await tx.execute(sql`
            INSERT INTO rfq_job_attachments (
              workspace_id, rfq_job_id, attachment_id, ordinal, file_name, format, file_hash,
              status, regions_count, lines_count, unreadable_count, ocr_status, error_message, manifest_json
            ) VALUES (
              ${workspaceId}, ${rfqJobId}, ${fm.attachmentId}, ${fm.ordinal}, ${fm.fileName}, ${fm.format},
              ${fm.fileHash}, ${fm.status}, ${fm.regionsCount}, ${fm.linesCount}, ${fm.unreadableCount},
              ${fm.ocrStatus}, ${fm.errorMessage}, ${jsonb(fm.manifest)}
            )
            ON CONFLICT (workspace_id, rfq_job_id, attachment_id) DO NOTHING`);
        }

        const lineRows = combinedLines.map((l) => ({
          id: randomUUID(),
          line_ordinal: l.lineOrdinal,
          line_key: l.lineKey,
          attachment_id: l.attachmentId,
          sheet_name: l.sheetName,
          page_number: l.pageNumber,
          row_ordinal: l.rowOrdinal,
          raw_text: l.rawText.slice(0, 2000),
          extracted_code: l.extractedCode,
          extracted_description: l.extractedDescription.slice(0, 1000),
          quantity: l.quantity,
          unit: l.unit,
          requested_tier: l.requestedTier,
          shared_heading: l.sharedHeading,
          conditions: l.conditions,
          source_coordinates: {
            fileName: l.fileName,
            sheetName: l.sheetName,
            pageNumber: l.pageNumber,
            rowOrdinal: l.rowOrdinal,
            lineKey: l.lineKey,
          },
          is_duplicate: l.isDuplicate,
          group_key: l.groupKey,
        }));

        for (const batch of slices(lineRows, 1000)) {
          await tx.execute(sql`
            INSERT INTO rfq_lines (
              id, workspace_id, rfq_job_id, line_ordinal, line_key, attachment_id, sheet_name, page_number, row_ordinal,
              raw_text, extracted_code, extracted_description, quantity, unit, requested_tier, shared_heading,
              conditions, source_coordinates, is_duplicate, group_key
            )
            SELECT x.id, ${workspaceId}, ${rfqJobId}, x.line_ordinal, x.line_key, x.attachment_id, x.sheet_name, x.page_number, x.row_ordinal,
                   x.raw_text, x.extracted_code, x.extracted_description, x.quantity, x.unit, x.requested_tier, x.shared_heading,
                   x.conditions, x.source_coordinates, x.is_duplicate, x.group_key
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
              id uuid, line_ordinal int, line_key text, attachment_id uuid, sheet_name text, page_number int, row_ordinal int,
              raw_text text, extracted_code text, extracted_description text, quantity text, unit text,
              requested_tier text, shared_heading text, conditions jsonb, source_coordinates jsonb, is_duplicate boolean, group_key text
            )`);

          await tx.execute(sql`
            INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
            SELECT ${workspaceId}, ${rfqJobId}, x.id, 'primary', 1, 'pending', 'pending'
            FROM jsonb_to_recordset(${JSON.stringify(batch.map((b) => ({ id: b.id })))}::jsonb) AS x(id uuid)`);
        }

        await this.jobs.enqueue(tx, {
          workspaceId,
          kind: 'process_rfq',
          refId: rfqJobId,
          dedupeKey: `rfq:${rfqJobId}:v1`,
          payload: { rfqJobId, revision: 1 },
        });

        if (userId) {
          await audit(tx, {
            workspaceId,
            userId,
            action: 'rfq.job.created',
            targetType: 'rfq_job',
            targetId: rfqJobId,
            metadata: {
              filesCount: uniqueAttachmentIds.length,
              failedFilesCount: attachmentManifests.filter((f) => f.status === 'failed').length,
              totalLines: combinedLines.length,
              unreadableRegions: allUnreadableRegions.length,
            },
            requestId,
          });
        }
      },
      { userId: userId ?? undefined },
    );

    this.jobs.wake();
    return this.getJob(workspaceId, rfqJobId, input.effectiveAudience);
  }

  /* ------------------------------------ Durable Worker Job Execution ---- */

  private async extractPendingAttachmentsInWorker(
    ws: string,
    rfqJobId: string,
    attachmentIds: string[],
    extendLease: () => Promise<unknown>,
  ): Promise<{ totalLines: number; unreadableRegions: Array<{ key: string; page: number | null; reason: string }> }> {
    const jobAtts = attachmentIds.map((attachmentId, idx) => ({
      attachment_id: attachmentId,
      ordinal: idx + 1,
    }));
    if (!jobAtts.length) return { totalLines: 0, unreadableRegions: [] };

    const attachmentManifests: Array<{
      attachmentId: string;
      ordinal: number;
      fileName: string;
      format: string;
      fileHash: string;
      status: 'parsed' | 'partial' | 'failed';
      regionsCount: number;
      linesCount: number;
      unreadableCount: number;
      ocrStatus: RfqSourceManifest['ocrStatus'];
      errorMessage: string | null;
      manifest: Record<string, unknown>;
    }> = [];
    const combinedLines: Array<ParsedRfqLine & { attachmentId: string; fileName: string }> = [];
    const allUnreadableRegions: Array<{ key: string; fileName: string; page: number | null; reason: string }> = [];
    const allWarnings: string[] = [];
    let totalRegions = 0;

    for (let idx = 0; idx < jobAtts.length; idx += 1) {
      const att = jobAtts[idx];
      let fetchedName = `attachment-${idx + 1}`;
      try {
        const { record, buffer } = await this.attachments.readAttachmentBytes(ws, att.attachment_id);
        fetchedName = record.fileName;
        const parsed = await this.parser.parseAttachment(record.fileName, record.format, buffer);
        await this.attachments.saveParsedManifest(ws, record.id, parsed.manifest as unknown as Record<string, unknown>);
        totalRegions += parsed.manifest.totalRegions;
        for (const ur of parsed.manifest.unreadableRegions) {
          allUnreadableRegions.push({ ...ur, fileName: record.fileName });
        }
        allWarnings.push(...parsed.manifest.warnings.map((w) => `${record.fileName}: ${w}`));
        const fileStatus: 'parsed' | 'partial' = parsed.manifest.unreadableRegions.length > 0 ? 'partial' : 'parsed';
        attachmentManifests.push({
          attachmentId: record.id,
          ordinal: att.ordinal,
          fileName: record.fileName,
          format: record.format,
          fileHash: parsed.manifest.fileHash,
          status: fileStatus,
          regionsCount: parsed.manifest.totalRegions,
          linesCount: parsed.lines.length,
          unreadableCount: parsed.manifest.unreadableRegions.length,
          ocrStatus: parsed.manifest.ocrStatus,
          errorMessage: null,
          manifest: parsed.manifest as unknown as Record<string, unknown>,
        });
        for (const line of parsed.lines) {
          combinedLines.push({
            ...line,
            lineOrdinal: combinedLines.length + 1,
            lineKey: jobAtts.length > 1 ? `f${idx + 1}:${line.lineKey}` : line.lineKey,
            attachmentId: record.id,
            fileName: record.fileName,
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Failed to parse attachment';
        allWarnings.push(`Attachment ${att.attachment_id}: ${errMsg}`);
        attachmentManifests.push({
          attachmentId: att.attachment_id,
          ordinal: att.ordinal,
          fileName: fetchedName,
          format: 'unknown',
          fileHash: '',
          status: 'failed',
          regionsCount: 0,
          linesCount: 0,
          unreadableCount: 1,
          ocrStatus: 'failed',
          errorMessage: errMsg,
          manifest: { error: errMsg },
        });
      }
      if (idx + 1 < jobAtts.length) await extendLease();
    }

    const docIntelligences = attachmentManifests
      .map((f) => (f.manifest as { documentIntelligence?: RfqDocumentIntelligence }).documentIntelligence)
      .filter((d): d is RfqDocumentIntelligence => Boolean(d));
    const mergedIntelligence = mergeRfqDocumentIntelligences(
      docIntelligences,
      attachmentManifests.map((f) => f.fileName),
      combinedLines.length,
    );

    const batchManifest = {
      filesCount: jobAtts.length,
      asyncExtractPending: false,
      files: attachmentManifests.map((f) => ({
        attachmentId: f.attachmentId,
        fileName: f.fileName,
        format: f.format,
        status: f.status,
        linesCount: f.linesCount,
        unreadableCount: f.unreadableCount,
        ocrStatus: f.ocrStatus,
        errorMessage: f.errorMessage,
      })),
      totalRegions,
      unreadableRegions: allUnreadableRegions,
      extractedLineCount: combinedLines.length,
      warnings: allWarnings,
      documentIntelligence: mergedIntelligence,
    };

    const lineRows = combinedLines.map((l) => ({
      id: randomUUID(),
      line_ordinal: l.lineOrdinal,
      line_key: l.lineKey,
      attachment_id: l.attachmentId,
      sheet_name: l.sheetName,
      page_number: l.pageNumber,
      row_ordinal: l.rowOrdinal,
      raw_text: l.rawText.slice(0, 2000),
      extracted_code: l.extractedCode,
      extracted_description: l.extractedDescription.slice(0, 1000),
      quantity: l.quantity,
      unit: l.unit,
      requested_tier: l.requestedTier,
      shared_heading: l.sharedHeading,
      conditions: l.conditions,
      source_coordinates: {
        fileName: l.fileName,
        sheetName: l.sheetName,
        pageNumber: l.pageNumber,
        rowOrdinal: l.rowOrdinal,
        lineKey: l.lineKey,
      },
      is_duplicate: l.isDuplicate,
      group_key: l.groupKey,
    }));

    await this.database.withTenant(ws, async (tx) => {
      const existingCount = await one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM rfq_lines WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}`,
      );
      if ((existingCount?.n ?? 0) === 0) {
        for (const batch of slices(lineRows, 1000)) {
          await tx.execute(sql`
            INSERT INTO rfq_lines (
              id, workspace_id, rfq_job_id, line_ordinal, line_key, attachment_id, sheet_name, page_number, row_ordinal,
              raw_text, extracted_code, extracted_description, quantity, unit, requested_tier, shared_heading,
              conditions, source_coordinates, is_duplicate, group_key
            )
            SELECT x.id, ${ws}, ${rfqJobId}, x.line_ordinal, x.line_key, x.attachment_id, x.sheet_name, x.page_number, x.row_ordinal,
                   x.raw_text, x.extracted_code, x.extracted_description, x.quantity, x.unit, x.requested_tier, x.shared_heading,
                   x.conditions, x.source_coordinates, x.is_duplicate, x.group_key
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
              id uuid, line_ordinal int, line_key text, attachment_id uuid, sheet_name text, page_number int, row_ordinal int,
              raw_text text, extracted_code text, extracted_description text, quantity text, unit text,
              requested_tier text, shared_heading text, conditions jsonb, source_coordinates jsonb, is_duplicate boolean, group_key text
            )`);

          await tx.execute(sql`
            INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
            SELECT ${ws}, ${rfqJobId}, x.id, 'primary', 1, 'pending', 'pending'
            FROM jsonb_to_recordset(${JSON.stringify(batch.map((b) => ({ id: b.id })))}::jsonb) AS x(id uuid)`);
        }
      }

      for (const fm of attachmentManifests) {
        await tx.execute(sql`
          INSERT INTO rfq_job_attachments (
            workspace_id, rfq_job_id, attachment_id, ordinal, file_name, format, file_hash,
            status, regions_count, lines_count, unreadable_count, ocr_status, error_message, manifest_json
          ) VALUES (
            ${ws}, ${rfqJobId}, ${fm.attachmentId}, ${fm.ordinal}, ${fm.fileName}, ${fm.format},
            ${fm.fileHash}, ${fm.status}, ${fm.regionsCount}, ${fm.linesCount}, ${fm.unreadableCount},
            ${fm.ocrStatus}, ${fm.errorMessage}, ${jsonb(fm.manifest)}
          )
          ON CONFLICT (workspace_id, rfq_job_id, attachment_id) DO UPDATE SET
            file_hash = EXCLUDED.file_hash,
            status = EXCLUDED.status,
            regions_count = EXCLUDED.regions_count,
            lines_count = EXCLUDED.lines_count,
            unreadable_count = EXCLUDED.unreadable_count,
            ocr_status = EXCLUDED.ocr_status,
            error_message = EXCLUDED.error_message,
            manifest_json = EXCLUDED.manifest_json`);
      }

      const existingJob = await one<{ manifest: Record<string, unknown> | null }>(
        tx,
        sql`SELECT manifest FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      );
      const preservedMessageFacts =
        existingJob?.manifest && typeof existingJob.manifest.messageFacts === 'object'
          ? existingJob.manifest.messageFacts
          : undefined;
      const mergedBatchManifest = preservedMessageFacts
        ? { ...batchManifest, messageFacts: preservedMessageFacts }
        : batchManifest;

      await tx.execute(sql`
        UPDATE rfq_jobs
        SET total_regions = ${totalRegions},
            total_lines = ${combinedLines.length},
            manifest = ${jsonb(mergedBatchManifest)},
            updated_at = now()
        WHERE workspace_id = ${ws} AND id = ${rfqJobId}`);
    });

    return { totalLines: combinedLines.length, unreadableRegions: allUnreadableRegions };
  }

  private hasUsefulDescriptionForFallback(code: string | null, description: string): boolean {
    const trimmed = description.trim();
    if (trimmed.length < 6) return false;
    const normDesc = normalizeText(trimmed);
    if (code) {
      const normCode = normalizeText(normalizeIdentifierCode(code));
      if (!normDesc || normDesc === normCode) return false;
      const withoutCode = normDesc.replace(normCode, '').trim();
      const alphaWords = withoutCode.split(/\s+/).filter((w) => /[a-z\u0900-\u097f]{2,}/i.test(w));
      return alphaWords.length >= 2 || withoutCode.length >= 8;
    }
    return normDesc.length >= 4;
  }

  async runProcessRfqJob(job: KnowledgeJob, extendLease: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const spans = new SpanRecorder();
    const ws = job.workspace_id;
    const rawRfqId = job.payload.rfqJobId ?? job.ref_id ?? '';
    const rfqJobId = typeof rawRfqId === 'string' ? rawRfqId : '';
    const revision = Number(job.payload.revision ?? 1);
    if (!rfqJobId) return { skipped: 'missing_rfq_job_id' };

    const rfq = await spans.measure('load_job', () =>
      this.database.withTenant(ws, async (tx) => {
        const row = await one<{
          id: string;
          effective_audience: Projection;
          status: string;
          cancelled_at: string | null;
          total_lines: number;
          manifest: {
            asyncExtractPending?: boolean;
            pendingAttachmentIds?: string[];
            unreadableRegions?: Array<{ key: string; page: number | null; reason: string }>;
          };
        }>(
          tx,
          sql`SELECT id, effective_audience, status, cancelled_at, total_lines, manifest
              FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
        );
        if (!row || row.cancelled_at || row.status === 'cancelled') return null;
        await tx.execute(sql`UPDATE rfq_jobs SET status = 'running', updated_at = now() WHERE workspace_id = ${ws} AND id = ${rfqJobId}`);
        return row;
      }),
    );
    if (!rfq) return { skipped: 'cancelled_or_missing' };

    let unreadableCount = rfq.manifest?.unreadableRegions?.length ?? 0;
    if (rfq.total_lines === 0 && (job.payload.needsExtraction === true || rfq.manifest?.asyncExtractPending === true)) {
      const payloadAttIds = Array.isArray(job.payload.attachmentIds)
        ? job.payload.attachmentIds.filter((x): x is string => typeof x === 'string')
        : (rfq.manifest?.pendingAttachmentIds ?? []);
      const extracted = await spans.measure('worker_extract_attachments', () =>
        this.extractPendingAttachmentsInWorker(ws, rfqJobId, payloadAttIds, extendLease),
      );
      unreadableCount = extracted.unreadableRegions.length;
    }

    // Load all pending lines for this revision (resumable after crash!)
    const pendingLines = await spans.measure('load_pending_lines', () =>
      this.database.withTenant(ws, (tx) =>
        q<{
          line_id: string;
          line_ordinal: number;
          line_key: string;
          extracted_code: string | null;
          extracted_description: string;
          quantity: string | null;
          unit: string | null;
          requested_tier: string | null;
          shared_heading: string | null;
          conditions: Record<string, unknown> | null;
          source_coordinates: Record<string, unknown> | null;
          group_key: string;
        }>(
          tx,
          sql`SELECT l.id AS line_id, l.line_ordinal, l.line_key, l.extracted_code, l.extracted_description,
                     l.quantity, l.unit, l.requested_tier, l.shared_heading, l.conditions, l.source_coordinates, l.group_key
              FROM rfq_lines l
              JOIN rfq_line_results r ON r.workspace_id = l.workspace_id AND r.rfq_line_id = l.id
              WHERE l.workspace_id = ${ws} AND l.rfq_job_id = ${rfqJobId}
                AND r.rfq_job_id = ${rfqJobId} AND r.revision = ${revision} AND r.status = 'pending'
              ORDER BY l.line_ordinal ASC`,
        ),
      ),
    );

    type LineResultUpdate = {
      rfq_line_id: string;
      status: 'verified' | 'clarification_needed' | 'no_verified_match' | 'failed';
      route_used: string;
      candidate_entity_id: string | null;
      candidate_code: string | null;
      candidate_title: string | null;
      candidates: unknown;
      commercial_summary: unknown;
      verdict: string;
      missing_data: string[];
      next_action: string | null;
      evidence_refs: unknown;
    };

    const persistCheckpoint = async (batchUpdates: LineResultUpdate[], updateLiveCounters: boolean) => {
      if (!batchUpdates.length) return;
      for (const batch of slices(batchUpdates, 500)) {
        await this.database.withTenant(ws, async (tx) => {
          await tx.execute(sql`
            UPDATE rfq_line_results r
            SET status = x.status,
                route_used = x.route_used,
                candidate_entity_id = x.candidate_entity_id,
                candidate_code = x.candidate_code,
                candidate_title = x.candidate_title,
                candidates = x.candidates,
                commercial_summary = x.commercial_summary,
                verdict = x.verdict,
                missing_data = ARRAY(SELECT jsonb_array_elements_text(x.missing_data)),
                next_action = x.next_action,
                evidence_refs = x.evidence_refs,
                updated_at = now()
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
              rfq_line_id uuid, status text, route_used text, candidate_entity_id uuid,
              candidate_code text, candidate_title text, candidates jsonb, commercial_summary jsonb,
              verdict text, missing_data jsonb, next_action text, evidence_refs jsonb
            )
            WHERE r.workspace_id = ${ws} AND r.rfq_job_id = ${rfqJobId}
              AND r.rfq_line_id = x.rfq_line_id AND r.revision = ${revision}
              AND r.status = 'pending'
              AND NOT EXISTS (
                SELECT 1 FROM rfq_line_results r2
                WHERE r2.workspace_id = r.workspace_id
                  AND r2.rfq_line_id = r.rfq_line_id
                  AND r2.revision > r.revision
              )`);

          if (updateLiveCounters) {
            await tx.execute(sql`
              UPDATE rfq_jobs j
              SET processed_lines = sub.processed,
                  verified_count = sub.verified,
                  clarification_count = sub.clarification,
                  unmatched_count = sub.unmatched,
                  failed_count = sub.failed,
                  updated_at = now()
              FROM (
                SELECT
                  count(*) FILTER (WHERE status <> 'pending')::int AS processed,
                  count(*) FILTER (WHERE status = 'verified')::int AS verified,
                  count(*) FILTER (WHERE status = 'clarification_needed')::int AS clarification,
                  count(*) FILTER (WHERE status = 'no_verified_match')::int AS unmatched,
                  count(*) FILTER (WHERE status = 'failed')::int AS failed
                FROM (
                  SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                  FROM rfq_line_results
                  WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                  ORDER BY rfq_line_id, revision DESC
                ) latest
              ) sub
              WHERE j.workspace_id = ${ws} AND j.id = ${rfqJobId} AND j.cancelled_at IS NULL`);
          }
        });
      }
    };

    if (pendingLines.length > 0) {
      // Cumulative demand tracker across repeated SKU lines in the same RFQ job
      const cumulativeDemand = new Map<string, Decimal>();

      // Phase 1: Bulk exact + fault-tolerant code typo/OCR lookup across ALL pending lines (NO 500-row cap!)
      const bulkItems = pendingLines.map((l) => ({
        ref: l.line_key,
        query: l.extracted_code || l.extracted_description,
        description: l.extracted_description,
        quantity: l.quantity ?? undefined,
      }));

      const bulkRes = await spans.measure('phase1_bulk_lookup', () =>
        this.retrieval.bulkLookup(ws, {
          items: bulkItems,
          projection: rfq.effective_audience,
        }),
      );

      const phase1Updates: LineResultUpdate[] = [];
      const unresolvedForDiscovery: Array<{ line: (typeof pendingLines)[number]; idx: number }> = [];

      for (let i = 0; i < pendingLines.length; i += 1) {
        const line = pendingLines[i];
        const hit = bulkRes.results[i];
        if (hit.status === 'matched') {
          // Enforce identical commercial eligibility across exact, discovery, and RFQ (A03 + §7)!
          // Never synthesize a missing observedAt timestamp.
          const priceOutcome = selectEligiblePriceObservations(
            hit.prices.map((p) => ({
              valueState: p.state,
              amount: p.amount,
              currency: p.currency,
              basis: p.basis,
              priceListScope: p.scope,
              minQuantity: p.minQuantity,
              validFrom: p.validFrom ?? null,
              validTo: p.validTo ?? null,
              observedAt: p.observedAt ?? null,
              evidenceId: p.evidenceId,
            })),
            {
              asOfMs: Date.now(),
              requestedQty: line.quantity ? new Decimal(line.quantity) : null,
              buyerScope: line.requested_tier ?? null,
            },
          );
          const chosenPrice = priceOutcome.status === 'resolved' ? priceOutcome.chosen : null;
          const chosenAmount = priceOutcome.status === 'resolved' ? priceOutcome.effectiveAmount : null;

          // Unified stock & cumulative demand check per (entityId, location)
          const stockLocation = hit.stock?.location ?? '';
          const demandKey = `${hit.entity.entityId}:${stockLocation}`;
          const stockEval = evaluateStockFulfillment({
            stock: hit.stock,
            requestedQty: line.quantity,
            previouslyAllocatedQty: cumulativeDemand.get(demandKey) ?? new Decimal(0),
          });
          cumulativeDemand.set(demandKey, stockEval.nextAllocatedQty);
          const effectiveStockStatus = line.quantity ? stockEval.status : hit.stockStatus;

          const parserBlockers = collectParserConfirmationBlockers(line.conditions);
          const missingData: string[] = [...parserBlockers.missingCodes];
          if (priceOutcome.status === 'ineligible') missingData.push(`price_${priceOutcome.reasonCode}`);
          else if (priceOutcome.status === 'stale') missingData.push('price_stale');
          else if (priceOutcome.status === 'conflicting') missingData.push('price_conflicting');
          else if (!chosenPrice) missingData.push('price_missing');
          if (line.quantity && effectiveStockStatus === 'on_hand_only') missingData.push('sellable_stock_unverified_on_hand_only');
          if (line.quantity && effectiveStockStatus === 'unknown') missingData.push('stock_unreported');
          if (line.quantity && effectiveStockStatus === 'insufficient') missingData.push('stock_insufficient');

          const lineTotal =
            chosenAmount !== null && line.quantity
              ? new Decimal(chosenAmount).times(new Decimal(line.quantity)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
              : null;

          const evidenceRefs = [
            ...(chosenPrice?.evidenceId ? [{ evidenceId: chosenPrice.evidenceId, field: 'price' }] : []),
            ...(hit.stock?.evidenceId ? [{ evidenceId: hit.stock.evidenceId, field: 'stock' }] : []),
          ];

          // Preserve actual similarity score for fuzzy hits (never fabricate score: 1)
          const matchScore = hit.score;

          // Keep verified price visible, NEVER mark insufficient/on-hand-only stock or parser-flagged ambiguity as 'verified'!
          const hasStockDecisionRequired =
            Boolean(line.quantity) && (effectiveStockStatus === 'insufficient' || effectiveStockStatus === 'on_hand_only');
          const hasParserBlocker = parserBlockers.missingCodes.length > 0;
          const isClarification = !chosenPrice || hasStockDecisionRequired || hasParserBlocker;

          const shortfallPrompt =
            effectiveStockStatus === 'insufficient' && line.quantity
              ? formatStockShortfallPrompt({
                  unitPrice: chosenAmount,
                  currency: chosenPrice?.currency ?? null,
                  basis: chosenPrice?.basis ?? null,
                  available: stockEval.availableForLine ?? hit.stock?.quantity ?? '0',
                  requested: line.quantity,
                  unit: hit.stock?.unit ?? line.unit,
                })
              : null;

          const correctedFrom = (hit as { correctedFrom?: string | null }).correctedFrom ?? null;
          const correctionReason = (hit as { correctionReason?: string | null }).correctionReason ?? null;

          phase1Updates.push({
            rfq_line_id: line.line_id,
            status: isClarification ? 'clarification_needed' : 'verified',
            route_used: hit.via === 'exact' ? 'exact_bulk' : hit.via === 'corrected' ? 'fuzzy_code_corrected' : 'fuzzy_bulk',
            candidate_entity_id: hit.entity.entityId,
            candidate_code: hit.entity.code,
            candidate_title: hit.entity.title,
            candidates: [{ entityId: hit.entity.entityId, code: hit.entity.code, title: hit.entity.title, score: matchScore }],
            commercial_summary: {
              unitPrice: chosenAmount,
              currency: chosenPrice?.currency ?? null,
              basis: chosenPrice?.basis ?? null,
              scope: chosenPrice?.priceListScope ?? null,
              quantity: line.quantity,
              lineTotal,
              stockQuantity: hit.stock?.quantity ?? null,
              availableForLine: stockEval.availableForLine,
              cumulativeDemand: stockEval.cumulativeDemand,
              shortfallQuantity: stockEval.shortfall,
              stockKind: hit.stock?.kind ?? null,
              stockStatus: effectiveStockStatus,
              ...(correctedFrom ? { correctedFrom, correctionReason } : {}),
            },
            verdict:
              missingData.length === 0
                ? 'verified_match'
                : hasParserBlocker
                  ? 'awaiting_clarification'
                  : priceOutcome.status === 'ineligible'
                    ? `price_ineligible_${priceOutcome.reasonCode}`
                    : !chosenPrice
                      ? 'identity_matched_price_missing'
                      : effectiveStockStatus === 'on_hand_only'
                        ? 'verified_price_on_hand_stock_only'
                        : effectiveStockStatus === 'insufficient'
                          ? 'verified_price_stock_short'
                          : 'verified_price_stock_unknown',
            missing_data: missingData,
            next_action:
              parserBlockers.actionNote ??
              (priceOutcome.status === 'ineligible'
                ? priceOutcome.reason
                : !chosenPrice
                  ? 'Confirm unit price before quoting'
                  : effectiveStockStatus === 'on_hand_only'
                    ? 'Verify sellable stock (physical on-hand only)'
                    : shortfallPrompt),
            evidence_refs: evidenceRefs,
          });
        } else if (hit.status === 'ambiguous') {
          phase1Updates.push({
            rfq_line_id: line.line_id,
            status: 'clarification_needed',
            route_used: 'fuzzy_bulk',
            candidate_entity_id: null,
            candidate_code: null,
            candidate_title: null,
            candidates: hit.candidates,
            commercial_summary: { quantity: line.quantity },
            verdict: 'ambiguous_candidates',
            missing_data: ['candidate_disambiguation'],
            next_action: `Select exact SKU among ${hit.candidates.map((c) => c.code).join(', ')}`,
            evidence_refs: [],
          });
        } else {
          unresolvedForDiscovery.push({ line, idx: i });
        }
      }

      // EARLY EXACT CHECKPOINT: commit ALL Phase 1 exact/fuzzy hits IMMEDIATELY before starting slow Phase 2!
      // Ensures fast exact matches appear immediately and survive any downstream semantic failure.
      if (phase1Updates.length > 0) {
        await spans.measure('phase1_checkpoint_commit', () =>
          persistCheckpoint(phase1Updates, unresolvedForDiscovery.length > 0),
        );
      }

      // Phase 2: Grouped batched capability + lexical/semantic discovery for ALL descriptive unmatched lines!
      // Also recovers recall for unknown explicit codes that carry a useful technical description (marked as proposed alternatives).
      if (unresolvedForDiscovery.length > 0) {
        const groups = new Map<string, Array<(typeof pendingLines)[number]>>();
        for (const { line } of unresolvedForDiscovery) {
          const list = groups.get(line.group_key) ?? [];
          list.push(line);
          groups.set(line.group_key, list);
        }
        const groupEntries = [...groups.entries()];

        const candidateDescriptions = groupEntries
          .map(([gkey, groupLines]) => {
            const rep = groupLines[0];
            const desc = (rep?.extracted_description || '').trim();
            const heading = (rep?.shared_heading || '').trim();
            const notes = typeof rep?.conditions?.notes === 'string' ? rep.conditions.notes.trim() : '';
            const code = rep?.extracted_code ?? null;
            const useful = code ? this.hasUsefulDescriptionForFallback(code, desc) : desc.length >= 4;
            const enrichedQuery = [desc, heading, notes].filter(Boolean).join(' — ');
            return { gkey, groupLines, qtext: enrichedQuery || desc, hasCode: Boolean(code), useful };
          });

        const eligibleMeta = candidateDescriptions.filter((g) => g.useful);

        // Single check for workspace embeddings; SKIP redundant 500-row FTS prescreen when embeddings exist!
        const candidateGroupKeys = new Set<string>();
        const hasWorkspaceEmbeddings = eligibleMeta.length > 0
          ? await spans.measure('phase2_embedding_check', () =>
              this.database.withTenant(ws, async (tx) => {
                const emb = await one<{ exists: boolean }>(
                  tx,
                  sql`SELECT EXISTS(SELECT 1 FROM knowledge_embeddings WHERE workspace_id = ${ws} LIMIT 1) AS exists`,
                );
                const hasEmb = Boolean(emb?.exists);
                if (!hasEmb) {
                  for (const batch of slices(eligibleMeta, 500)) {
                    const hits = await q<{ gkey: string }>(
                      tx,
                      sql`SELECT g.gkey
                          FROM jsonb_to_recordset(${JSON.stringify(batch.map((b) => ({ gkey: b.gkey, qtext: b.qtext })))}::jsonb)
                            AS g(gkey text, qtext text)
                          WHERE EXISTS (
                            SELECT 1 FROM knowledge_chunks c
                            JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
                            WHERE c.workspace_id = ${ws} AND c.status = 'active' AND s.deleted_at IS NULL
                              AND c.generation = s.active_generation
                              ${rfq.effective_audience === 'buyer' ? sql`AND c.projection = 'buyer'` : sql``}
                              AND (
                                to_tsvector('english', c.content) @@ websearch_to_tsquery('english', g.qtext)
                                OR to_tsvector('simple', c.content) @@ plainto_tsquery('simple', g.qtext)
                              )
                          )
                          OR EXISTS (
                            SELECT 1 FROM capability_concepts cc
                            WHERE cc.workspace_id = ${ws} AND cc.review_state = 'approved'
                              AND EXISTS (SELECT 1 FROM unnest(cc.phrases) p WHERE length(p) >= 3 AND lower(g.qtext) LIKE '%' || lower(p) || '%')
                          )`,
                    );
                    for (const h of hits) candidateGroupKeys.add(h.gkey);
                  }
                }
                return hasEmb;
              }),
            )
          : false;

        const groupsNeedingDiscovery: Array<{ gkey: string; groupLines: Array<(typeof pendingLines)[number]>; qtext: string; isUnknownCodeFallback: boolean }> = [];
        const immediateNoMatchUpdates: LineResultUpdate[] = [];

        for (const item of candidateDescriptions) {
          const eligible = item.useful && (hasWorkspaceEmbeddings || candidateGroupKeys.has(item.gkey));
          if (eligible) {
            groupsNeedingDiscovery.push({
              gkey: item.gkey,
              groupLines: item.groupLines,
              qtext: item.qtext,
              isUnknownCodeFallback: item.hasCode,
            });
          } else {
            for (const line of item.groupLines) {
              immediateNoMatchUpdates.push({
                rfq_line_id: line.line_id,
                status: 'no_verified_match',
                route_used: !item.hasCode && item.qtext.length >= 4 ? 'discovery_none' : 'exact_none',
                candidate_entity_id: null,
                candidate_code: null,
                candidate_title: null,
                candidates: [],
                commercial_summary: { quantity: line.quantity },
                verdict: 'no_verified_match',
                missing_data: ['catalog_match'],
                next_action: 'Source manually or confirm SKU with buyer',
                evidence_refs: [],
              });
            }
          }
        }

        if (immediateNoMatchUpdates.length > 0) {
          await spans.measure('phase2_instant_unmatched_commit', () =>
            persistCheckpoint(immediateNoMatchUpdates, groupsNeedingDiscovery.length > 0),
          );
        }

        // Batched discovery waves of 128 groups (64 inputs per embedBatch call + set-based lateral SQL + wave checkpoints!)
        let groupsProcessed = 0;
        const totalWaves = Math.ceil(groupsNeedingDiscovery.length / 128);
        let waveIdx = 0;

        for (const groupWave of slices(groupsNeedingDiscovery, 128)) {
          waveIdx += 1;
          if (groupsProcessed > 0) {
            const stillActive = await this.isJobActive(ws, rfqJobId);
            if (!stillActive) return { skipped: 'cancelled_mid_run' };
            await extendLease();
          }

          let discoveredMap = new Map<string, Awaited<ReturnType<KnowledgeRetrievalService['discover']>>>();
          let waveFailed = false;
          try {
            discoveredMap = await spans.measure(`phase2_wave_${waveIdx}_discover`, () =>
              this.retrieval.discoverBatch(ws, {
                queries: groupWave.map((g) => ({ key: g.gkey, query: g.qtext })),
                projection: rfq.effective_audience,
                k: 5,
                disableSemantic: !hasWorkspaceEmbeddings,
                embedBatchSize: 64,
              }),
            );
          } catch (err) {
            waveFailed = true;
            this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'RFQ batched discovery wave failed');
          }
          groupsProcessed += groupWave.length;

          const waveUpdates: LineResultUpdate[] = [];
          for (const g of groupWave) {
            const discovered = discoveredMap.get(g.gkey) ?? null;
            const analyzedDemand = analyzeRequestedDemand(g.qtext);
            const verifiedCandidates = (discovered?.candidates ?? []).filter(
              (c) => verifyCandidateRelevance(analyzedDemand, c).accepted,
            );
            const top = verifiedCandidates[0] ?? null;
            const runnerUp = verifiedCandidates[1] ?? null;
            const isAmbiguousTop = Boolean(top && runnerUp && top.score > 0 && runnerUp.score >= top.score * 0.92);

            for (const line of g.groupLines) {
              if (waveFailed || (discovered?.degraded && !top)) {
                waveUpdates.push({
                  rfq_line_id: line.line_id,
                  status: 'failed',
                  route_used: 'discovery_error',
                  candidate_entity_id: null,
                  candidate_code: null,
                  candidate_title: null,
                  candidates: [],
                  commercial_summary: { quantity: line.quantity },
                  verdict: 'retrieval_failed',
                  missing_data: ['retrieval_unavailable'],
                  next_action: 'Retry RFQ processing once retrieval service recovers',
                  evidence_refs: [],
                });
                continue;
              }

              if (
                top &&
                top.entityId &&
                top.code &&
                top.title &&
                (top.capabilities.some((c) => c.polarity === 'supports') || top.routes.lexical || top.routes.semantic)
              ) {
                const pOutcome = selectEligiblePriceObservations(
                  top.observations
                    .filter((o) => o.kind === 'price')
                    .map((o) => ({
                      valueState: o.valueState,
                      amount: o.amount,
                      currency: o.currency,
                      basis: o.basis,
                      priceListScope: o.scope,
                      minQuantity: o.minQuantity,
                      validFrom: o.validFrom,
                      validTo: o.validTo,
                      observedAt: o.observedAt ?? null,
                      evidenceId: o.evidenceId,
                    })),
                  {
                    asOfMs: Date.now(),
                    requestedQty: line.quantity ? new Decimal(line.quantity) : null,
                    buyerScope: line.requested_tier ?? null,
                  },
                );
                const chosenPrice = pOutcome.status === 'resolved' ? pOutcome.chosen : null;
                const chosenAmount = pOutcome.status === 'resolved' ? pOutcome.effectiveAmount : null;
                const lineTotal =
                  chosenAmount !== null && line.quantity
                    ? new Decimal(chosenAmount).times(new Decimal(line.quantity)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
                    : null;

                // Evaluate stock & cumulative demand identically on discovered matches too!
                const stockObs =
                  top.observations.find((o) => o.kind === 'stock_sellable') ??
                  top.observations.find((o) => o.kind === 'stock_physical') ??
                  null;
                const demandKey = `${top.entityId}:${stockObs?.location ?? ''}`;
                const stockEval = evaluateStockFulfillment({
                  stock: stockObs
                    ? {
                        kind: stockObs.kind,
                        state: stockObs.valueState,
                        quantity: stockObs.valueState === 'zero' ? '0' : stockObs.quantity,
                        unit: stockObs.unit,
                        location: stockObs.location,
                        reservationsDeducted: stockObs.reservationsDeducted,
                        observedAt: stockObs.observedAt ?? null,
                        evidenceId: stockObs.evidenceId,
                      }
                    : null,
                  requestedQty: line.quantity,
                  previouslyAllocatedQty: cumulativeDemand.get(demandKey) ?? new Decimal(0),
                });
                if (!g.isUnknownCodeFallback) {
                  cumulativeDemand.set(demandKey, stockEval.nextAllocatedQty);
                }

                const parserBlockers = collectParserConfirmationBlockers(line.conditions);
                const hasParserBlocker = parserBlockers.missingCodes.length > 0;
                const hasStockBlocker =
                  Boolean(line.quantity) && (stockEval.status === 'insufficient' || stockEval.status === 'on_hand_only');
                const isExcludedUnsupported = top.capabilities.some((c) => c.polarity === 'excludes');
                const isCapVerified =
                  !g.isUnknownCodeFallback &&
                  !isAmbiguousTop &&
                  !hasStockBlocker &&
                  !hasParserBlocker &&
                  top.capabilities.some((c) => c.polarity === 'supports') &&
                  Boolean(chosenPrice);

                const missingData: string[] = [...parserBlockers.missingCodes];
                if (g.isUnknownCodeFallback) missingData.push('unknown_explicit_code');
                if (!chosenPrice) missingData.push(pOutcome.status === 'ineligible' ? `price_${pOutcome.reasonCode}` : 'price_missing');
                if (line.quantity && stockEval.status === 'insufficient') missingData.push('stock_insufficient');
                if (line.quantity && stockEval.status === 'on_hand_only') missingData.push('sellable_stock_unverified_on_hand_only');

                const verdict = g.isUnknownCodeFallback
                  ? 'unknown_code_suggested_alternative'
                  : isExcludedUnsupported
                    ? 'unsupported'
                    : hasParserBlocker
                      ? 'awaiting_clarification'
                      : isAmbiguousTop
                        ? 'ambiguous'
                        : hasStockBlocker && chosenPrice
                          ? stockEval.status === 'insufficient'
                            ? 'verified_price_stock_short'
                            : 'verified_price_on_hand_stock_only'
                          : isCapVerified
                            ? 'verified'
                            : chosenPrice
                              ? 'conditional'
                              : 'awaiting_clarification';

                const nextAction = g.isUnknownCodeFallback
                  ? `Code "${line.extracted_code}" not found; confirm suggested alternative ${top.code} (${top.title}) or source manually`
                  : parserBlockers.actionNote
                    ? parserBlockers.actionNote
                    : isCapVerified && !isExcludedUnsupported
                      ? null
                      : stockEval.status === 'insufficient' && line.quantity
                        ? formatStockShortfallPrompt({
                            unitPrice: chosenAmount,
                            currency: chosenPrice?.currency ?? null,
                            basis: chosenPrice?.basis ?? null,
                            available: stockEval.availableForLine ?? stockObs?.quantity ?? '0',
                            requested: line.quantity,
                            unit: stockObs?.unit ?? line.unit,
                          })
                        : isAmbiguousTop
                          ? 'Disambiguate between matching candidates'
                          : 'Confirm suggested offering fit & pricing';

                waveUpdates.push({
                  rfq_line_id: line.line_id,
                  status: isCapVerified && !isExcludedUnsupported ? 'verified' : 'clarification_needed',
                  route_used: g.isUnknownCodeFallback
                    ? 'description_fallback_for_unknown_code'
                    : top.capabilities.length
                      ? 'capability_discovery'
                      : top.routes.lexical
                        ? 'lexical_semantic'
                        : 'semantic_only',
                  candidate_entity_id: top.entityId,
                  candidate_code: top.code,
                  candidate_title: top.title,
                  candidates: discovered!.candidates.slice(0, 3).map((c) => ({
                    entityId: c.entityId,
                    code: c.code,
                    title: c.title,
                    score: c.score,
                  })),
                  commercial_summary: {
                    unitPrice: chosenAmount,
                    currency: chosenPrice?.currency ?? null,
                    basis: chosenPrice?.basis ?? null,
                    quantity: line.quantity,
                    lineTotal,
                    stockQuantity: stockObs?.quantity ?? null,
                    availableForLine: stockEval.availableForLine,
                    shortfallQuantity: stockEval.shortfall,
                    stockStatus: line.quantity ? stockEval.status : 'unknown',
                    ...(g.isUnknownCodeFallback ? { requestedUnknownCode: line.extracted_code, suggestedAlternative: true } : {}),
                  },
                  verdict,
                  missing_data: missingData,
                  next_action: nextAction,
                  evidence_refs: top.evidenceIds.slice(0, 3).map((eid) => ({ evidenceId: eid })),
                });
              } else {
                waveUpdates.push({
                  rfq_line_id: line.line_id,
                  status: 'no_verified_match',
                  route_used: g.isUnknownCodeFallback ? 'exact_none' : 'discovery_none',
                  candidate_entity_id: null,
                  candidate_code: null,
                  candidate_title: null,
                  candidates: [],
                  commercial_summary: { quantity: line.quantity },
                  verdict: g.isUnknownCodeFallback ? 'no_verified_match' : 'missing',
                  missing_data: ['catalog_match'],
                  next_action: 'Source manually or confirm SKU with buyer',
                  evidence_refs: [],
                });
              }
            }
          }

          await spans.measure(`phase2_wave_${waveIdx}_checkpoint`, () =>
            persistCheckpoint(waveUpdates, waveIdx < totalWaves),
          );
        }
      }
    }

    // Recompute exact counters from latest revision per line (never double-counts retries or duplicates!)
    const summary = await spans.measure('finalize_job_summary', () =>
      this.database.withTenant(ws, async (tx) => {
        const counts = await one<{
          total: number;
          processed: number;
          verified: number;
          clarification: number;
          unmatched: number;
          failed: number;
        }>(
          tx,
          sql`WITH latest AS (
                SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                FROM rfq_line_results
                WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                ORDER BY rfq_line_id, revision DESC
              )
              SELECT
                count(*)::int AS total,
                count(*) FILTER (WHERE status <> 'pending')::int AS processed,
                count(*) FILTER (WHERE status = 'verified')::int AS verified,
                count(*) FILTER (WHERE status = 'clarification_needed')::int AS clarification,
                count(*) FILTER (WHERE status = 'no_verified_match')::int AS unmatched,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
              FROM latest`,
        );
        const finalStatus = (counts?.failed ?? 0) > 0 || unreadableCount > 0 ? 'partial' : 'completed';
        const summaryText =
          `RFQ processed (${counts?.processed ?? 0}/${counts?.total ?? 0} lines): ` +
          `${counts?.verified ?? 0} verified, ${counts?.clarification ?? 0} need clarification, ` +
          `${counts?.unmatched ?? 0} unmatched` +
          ((counts?.failed ?? 0) > 0 ? `, ${counts!.failed} failed` : '') +
          (unreadableCount > 0 ? `. Warning: ${unreadableCount} unreadable page/region(s) require manual check.` : '.');

        const finalized = await one<{
          thread_id: string | null;
          turn_id: string | null;
          created_by: string | null;
          effective_audience: Projection;
        }>(
          tx,
          sql`UPDATE rfq_jobs
              SET status = ${finalStatus},
                  processed_lines = ${counts?.processed ?? 0},
                  verified_count = ${counts?.verified ?? 0},
                  clarification_count = ${counts?.clarification ?? 0},
                  unmatched_count = ${counts?.unmatched ?? 0},
                  failed_count = ${counts?.failed ?? 0},
                  summary_text = ${summaryText},
                  completed_at = now(),
                  updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${rfqJobId} AND cancelled_at IS NULL
              RETURNING thread_id, turn_id, created_by, effective_audience`,
        );

        // Durable post-commit RFQ continuation outbox entry (Section 6.1):
        // Enqueued ONLY for thread-bound RFQs with > 0 processed lines and complete extraction (never standalone center jobs or 0-line batches).
        if (
          finalized?.thread_id &&
          finalized.turn_id &&
          (counts?.total ?? 0) > 0 &&
          (counts?.processed ?? 0) === (counts?.total ?? 0)
        ) {
          const dedupeKey = `rfq_continuation:${rfqJobId}:rev${revision}:create_quotation`;
          await tx.execute(sql`
            INSERT INTO conversation_continuation_jobs (
              workspace_id, thread_id, turn_id, rfq_job_id, actor_user_id,
              effective_audience, job_kind, input_revision, requested_operation,
              dedupe_key, payload_json, status
            ) VALUES (
              ${ws}, ${finalized.thread_id}, ${finalized.turn_id}, ${rfqJobId},
              ${finalized.created_by}, ${finalized.effective_audience},
              'rfq_continuation', ${revision}, 'create_quotation',
              ${dedupeKey},
              ${jsonb({
                totalLines: counts?.total ?? 0,
                verifiedCount: counts?.verified ?? 0,
                clarificationCount: counts?.clarification ?? 0,
                unmatchedCount: counts?.unmatched ?? 0,
                failedCount: counts?.failed ?? 0,
                unreadableCount,
              })},
              'queued'
            )
            ON CONFLICT (workspace_id, dedupe_key) DO NOTHING`);
        }

        return { ...counts, status: finalStatus, summaryText };
      }),
    );

    const telemetry = spans.summary();
    this.logger.log(
      { workspace: redact(ws), rfqJob: redact(rfqJobId), ...summary, totalDurationMs: telemetry.totalDurationMs, spans: telemetry.spans },
      'RFQ job finished',
    );
    return { ...summary, telemetry };
  }

  private async isJobActive(ws: string, rfqJobId: string): Promise<boolean> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{ active: boolean }>(
        tx,
        sql`SELECT (cancelled_at IS NULL AND status <> 'cancelled') AS active FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      ),
    );
    return Boolean(row?.active);
  }

  /* ------------------------------------ Reads, Pagination & Export ----- */

  async listJobs(ws: string, effectiveAudience: Projection, limit = 25, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        thread_id: string | null;
        turn_id: string | null;
        attachment_id: string | null;
        effective_audience: Projection;
        status: string;
        total_regions: number;
        total_lines: number;
        processed_lines: number;
        verified_count: number;
        clarification_count: number;
        unmatched_count: number;
        failed_count: number;
        summary_text: string | null;
        created_by: string | null;
        created_by_name: string | null;
        created_by_role: string | null;
        is_own_job: boolean;
        created_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT r.id, r.thread_id, r.turn_id, r.attachment_id, r.effective_audience, r.status, r.total_regions, r.total_lines,
                   r.processed_lines, r.verified_count, r.clarification_count, r.unmatched_count, r.failed_count,
                   r.summary_text, r.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   COALESCE(m.role, 'member') AS created_by_role,
                   ${actor ? sql`(r.created_by = ${actor.userId})` : sql`true`} AS is_own_job,
                   r.created_at, r.completed_at
            FROM rfq_jobs r
            LEFT JOIN users u ON u.id = r.created_by
            LEFT JOIN memberships m ON m.workspace_id = r.workspace_id AND m.user_id = r.created_by
            WHERE r.workspace_id = ${ws}
              ${effectiveAudience === 'buyer' ? sql`AND r.effective_audience = 'buyer'` : sql``}
              ${actor && !actor.canViewAll ? sql`AND r.created_by = ${actor.userId}` : sql``}
            ORDER BY r.created_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  /**
   * Intelligent RFQ File Library with extracted document intelligence (client names,
   * emails, GSTINs, dates, keywords, summary), strict thread & creator metadata,
   * strictly linked Quotation status (`rfq_job_id`), and zero-false-positive precision search.
   */
  async listLibrary(
    ws: string,
    effectiveAudience: Projection,
    input: {
      q?: string;
      status?: string;
      quoteStatus?: 'all' | 'quoted' | 'in_review' | 'not_generated';
      threadId?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
    },
    actor?: ConversationActorScope,
  ) {
    const parsedQuery = parseCommercialSearchQuery(input.q ?? '');
    const fetchLimit = parsedQuery.hasCriteria ? 200 : Math.min(150, Math.max(1, input.limit ?? 80));

    return this.database.withTenant(ws, async (tx) => {
      const jobs = await q<{
        id: string;
        thread_id: string | null;
        thread_title: string | null;
        turn_id: string | null;
        attachment_id: string | null;
        effective_audience: Projection;
        status: string;
        total_regions: number;
        total_lines: number;
        processed_lines: number;
        verified_count: number;
        clarification_count: number;
        unmatched_count: number;
        failed_count: number;
        manifest: Record<string, unknown>;
        summary_text: string | null;
        created_by: string | null;
        created_by_name: string | null;
        created_by_role: string | null;
        is_own_job: boolean;
        created_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT r.id, r.thread_id, th.title AS thread_title, r.turn_id, r.attachment_id,
                   r.effective_audience, r.status, r.total_regions, r.total_lines, r.processed_lines,
                   r.verified_count, r.clarification_count, r.unmatched_count, r.failed_count,
                   r.manifest, r.summary_text, r.created_by,
                   COALESCE(NULLIF(trim(u.display_name), ''), split_part(u.email, '@', 1), 'Team member') AS created_by_name,
                   COALESCE(m.role, 'member') AS created_by_role,
                   ${actor ? sql`(r.created_by = ${actor.userId})` : sql`true`} AS is_own_job,
                   r.created_at, r.completed_at
            FROM rfq_jobs r
            LEFT JOIN conversation_threads th ON th.workspace_id = r.workspace_id AND th.id = r.thread_id
            LEFT JOIN users u ON u.id = r.created_by
            LEFT JOIN memberships m ON m.workspace_id = r.workspace_id AND m.user_id = r.created_by
            WHERE r.workspace_id = ${ws}
              ${effectiveAudience === 'buyer' ? sql`AND r.effective_audience = 'buyer'` : sql``}
              ${actor && !actor.canViewAll ? sql`AND r.created_by = ${actor.userId}` : sql``}
              ${input.threadId ? sql`AND r.thread_id = ${input.threadId}` : sql``}
              ${input.status && input.status !== 'all' ? sql`AND r.status = ${input.status}` : sql``}
              ${input.dateFrom ? sql`AND r.created_at >= ${input.dateFrom}::timestamptz` : sql``}
              ${input.dateTo ? sql`AND r.created_at <= (${input.dateTo}::date + interval '1 day')` : sql``}
            ORDER BY r.created_at DESC
            LIMIT ${fetchLimit}`,
      );

      if (jobs.length === 0) {
        return {
          items: [],
          total: 0,
          stats: { totalRfqs: 0, quotedCount: 0, inReviewCount: 0, notGeneratedCount: 0, attentionCount: 0 },
        };
      }

      const jobIds = jobs.map((j) => j.id);

      const [attachments, lineSnippets, linkedReviews] = await Promise.all([
        q<{
          rfq_job_id: string;
          attachment_id: string;
          ordinal: number;
          file_name: string;
          format: string;
          status: string;
          regions_count: number;
          lines_count: number;
          unreadable_count: number;
          manifest_json: Record<string, unknown>;
        }>(
          tx,
          sql`SELECT rfq_job_id, attachment_id, ordinal, file_name, format, status,
                     regions_count, lines_count, unreadable_count, manifest_json
              FROM rfq_job_attachments
              WHERE workspace_id = ${ws} AND rfq_job_id = ANY(${uuidArray(jobIds)})
              ORDER BY ordinal ASC`,
        ),
        q<{
          rfq_job_id: string;
          line_ordinal: number;
          raw_text: string;
          extracted_code: string | null;
          extracted_description: string;
          shared_heading: string | null;
        }>(
          tx,
          sql`SELECT rfq_job_id, line_ordinal, raw_text, extracted_code, extracted_description, shared_heading
              FROM (
                SELECT rfq_job_id, line_ordinal, raw_text, extracted_code, extracted_description, shared_heading,
                       row_number() OVER (PARTITION BY rfq_job_id ORDER BY line_ordinal ASC) AS rn
                FROM rfq_lines
                WHERE workspace_id = ${ws} AND rfq_job_id = ANY(${uuidArray(jobIds)})
              ) s
              WHERE s.rn <= 30`,
        ),
        q<{
          id: string;
          rfq_job_id: string | null;
          status: string;
          revision: number;
          buyer_name: string | null;
          buyer_details_json: Record<string, unknown>;
          totals_json: Record<string, unknown>;
          currency: string | null;
          created_by: string | null;
          updated_at: string;
        }>(
          tx,
          sql`SELECT id, rfq_job_id, status, revision, buyer_name, buyer_details_json, totals_json, currency, created_by, updated_at
              FROM quote_reviews
              WHERE workspace_id = ${ws}
                AND rfq_job_id = ANY(${uuidArray(jobIds)})
                AND status <> 'CANCELLED'
                ${effectiveAudience === 'buyer' ? sql`AND effective_audience = 'buyer'` : sql``}
              ORDER BY updated_at DESC`,
        ),
      ]);

      const reviewIds = linkedReviews.map((r) => r.id);
      const linkedDrafts =
        reviewIds.length > 0
          ? await q<{
              id: string;
              review_id: string;
              draft_code: string;
              version_number: number;
              buyer_name: string | null;
              approval_status: string;
              pdf_status: string;
              template_id: string;
              totals_json: Record<string, unknown>;
              currency: string | null;
              created_at: string;
            }>(
              tx,
              sql`SELECT id, review_id, draft_code, version_number, buyer_name, approval_status,
                         pdf_status, template_id, totals_json, currency, created_at
                  FROM quote_draft_versions
                  WHERE workspace_id = ${ws} AND review_id = ANY(${uuidArray(reviewIds)})
                  ORDER BY version_number DESC, created_at DESC`,
            )
          : [];

      const attsByJob = new Map<string, typeof attachments>();
      for (const a of attachments) {
        attsByJob.set(a.rfq_job_id, [...(attsByJob.get(a.rfq_job_id) ?? []), a]);
      }

      const linesByJob = new Map<string, typeof lineSnippets>();
      for (const l of lineSnippets) {
        linesByJob.set(l.rfq_job_id, [...(linesByJob.get(l.rfq_job_id) ?? []), l]);
      }

      const draftsByReview = new Map<string, typeof linkedDrafts>();
      for (const d of linkedDrafts) {
        draftsByReview.set(d.review_id, [...(draftsByReview.get(d.review_id) ?? []), d]);
      }

      const reviewsByJob = new Map<string, typeof linkedReviews>();
      for (const r of linkedReviews) {
        if (!r.rfq_job_id) continue;
        reviewsByJob.set(r.rfq_job_id, [...(reviewsByJob.get(r.rfq_job_id) ?? []), r]);
      }

      const allEnriched = jobs.map((job) => {
        const jobAtts = attsByJob.get(job.id) ?? [];
        const fileNames = jobAtts.map((a) => a.file_name).filter(Boolean);
        const jobLines = linesByJob.get(job.id) ?? [];
        const jobReviews = reviewsByJob.get(job.id) ?? [];
        const jobDrafts = jobReviews.flatMap((rev) => draftsByReview.get(rev.id) ?? []);

        const intel = coerceRfqDocumentIntelligence(job.manifest, {
          fileNames,
          summaryText: job.summary_text,
          threadTitle: job.thread_title,
          lineSnippets: jobLines.map((l) => ({
            rawText: l.raw_text,
            extractedCode: l.extracted_code,
            extractedDescription: l.extracted_description,
            sharedHeading: l.shared_heading,
          })),
        });

        // Also enrich client/tax/email hints from linked reviews if any exist
        const linkedClientNames = [...intel.clientNames];
        const linkedEmails = [...intel.emails];
        const linkedTaxIds = [...intel.taxIds];
        for (const rev of jobReviews) {
          if (rev.buyer_name?.trim() && !linkedClientNames.some((c) => c.toLowerCase() === rev.buyer_name!.trim().toLowerCase())) {
            linkedClientNames.push(rev.buyer_name.trim());
          }
          const bd = rev.buyer_details_json ?? {};
          if (typeof bd.email === 'string' && bd.email.trim()) linkedEmails.push(bd.email.trim().toLowerCase());
          if (typeof bd.taxId === 'string' && bd.taxId.trim()) linkedTaxIds.push(bd.taxId.trim().toUpperCase());
        }

        const latestDraft = jobDrafts[0] ?? null;
        const latestReview = jobReviews[0] ?? null;
        const quotationStatus: 'quoted' | 'in_review' | 'not_generated' =
          jobDrafts.length > 0 ? 'quoted' : jobReviews.length > 0 ? 'in_review' : 'not_generated';

        const hit = evaluateCommercialSearch(parsedQuery, {
          id: job.id,
          threadId: job.thread_id,
          threadTitle: job.thread_title,
          rfqJobId: job.id,
          fileNames,
          clientNames: linkedClientNames,
          emails: [...new Set(linkedEmails)],
          phones: intel.phones,
          gstins: intel.gstins,
          taxIds: [...new Set([...intel.taxIds, ...linkedTaxIds])],
          referenceNumbers: intel.referenceNumbers,
          dates: [...intel.documentDates, ...intel.documentDateLabels, job.created_at, job.completed_at].filter(
            (v): v is string => Boolean(v),
          ),
          locations: intel.locations,
          itemCodes: intel.itemCodes,
          itemTitles: jobLines.map((l) => l.extracted_description).slice(0, 25),
          keywords: intel.keywords,
          creatorName: job.created_by_name,
          creatorRole: job.created_by_role,
          shortSummary: `${intel.shortSummary} ${job.summary_text ?? ''}`.trim(),
          rawExcerpt: intel.rawExcerpt,
          linkedQuoteCodes: jobDrafts.map((d) => d.draft_code),
        });

        return {
          id: job.id,
          threadId: job.thread_id,
          threadTitle: job.thread_title,
          turnId: job.turn_id,
          effectiveAudience: job.effective_audience,
          status: job.status,
          totalRegions: job.total_regions,
          totalLines: job.total_lines,
          processedLines: job.processed_lines,
          verifiedCount: job.verified_count,
          clarificationCount: job.clarification_count,
          unmatchedCount: job.unmatched_count,
          failedCount: job.failed_count,
          summaryText: job.summary_text,
          createdBy: job.created_by,
          createdByName: job.created_by_name,
          createdByRole: job.created_by_role,
          isOwnJob: job.is_own_job,
          createdAt: job.created_at,
          completedAt: job.completed_at,
          files: jobAtts.map((a) => ({
            attachmentId: a.attachment_id,
            fileName: a.file_name,
            format: a.format,
            status: a.status,
            linesCount: a.lines_count,
            unreadableCount: a.unreadable_count,
          })),
          intelligence: {
            ...intel,
            clientNames: [...new Set(linkedClientNames)],
            emails: [...new Set(linkedEmails)],
            taxIds: [...new Set([...intel.taxIds, ...linkedTaxIds])],
          },
          quoteLinkage: {
            quotationStatus,
            reviewCount: jobReviews.length,
            draftCount: jobDrafts.length,
            latestReviewId: latestReview?.id ?? null,
            latestReviewStatus: latestReview?.status ?? null,
            latestDraftId: latestDraft?.id ?? null,
            latestDraftCode: latestDraft?.draft_code ?? null,
            latestDraftApprovalStatus: latestDraft?.approval_status ?? null,
            latestDraftPdfStatus: latestDraft?.pdf_status ?? null,
            latestDraftGrandTotal: (latestDraft?.totals_json?.grandTotal as string | null | undefined) ?? null,
            latestDraftCurrency: latestDraft?.currency ?? null,
            linkedDrafts: jobDrafts.map((d) => ({
              id: d.id,
              reviewId: d.review_id,
              draftCode: d.draft_code,
              versionNumber: d.version_number,
              approvalStatus: d.approval_status,
              pdfStatus: d.pdf_status,
              createdAt: d.created_at,
            })),
          },
          matchScore: hit.score,
          matchReasons: hit.matchReasons,
          _matched: hit.matched,
        };
      });

      const stats = {
        totalRfqs: allEnriched.length,
        quotedCount: allEnriched.filter((j) => j.quoteLinkage.quotationStatus === 'quoted').length,
        inReviewCount: allEnriched.filter((j) => j.quoteLinkage.quotationStatus === 'in_review').length,
        notGeneratedCount: allEnriched.filter((j) => j.quoteLinkage.quotationStatus === 'not_generated').length,
        attentionCount: allEnriched.filter((j) => j.failedCount > 0 || j.clarificationCount > 0 || j.status === 'partial').length,
      };

      const filtered = allEnriched
        .filter((item) => item._matched)
        .filter((item) => {
          if (!input.quoteStatus || input.quoteStatus === 'all') return true;
          return item.quoteLinkage.quotationStatus === input.quoteStatus;
        })
        .sort((a, b) => {
          if (parsedQuery.hasCriteria && b.matchScore !== a.matchScore) {
            return b.matchScore - a.matchScore;
          }
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        })
        .map(({ _matched: _ignore, ...rest }) => rest);

      return {
        items: filtered,
        total: filtered.length,
        stats,
      };
    });
  }

  async getJob(ws: string, rfqJobId: string, effectiveAudience: Projection, actor?: ConversationActorScope) {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{
        id: string;
        thread_id: string | null;
        turn_id: string | null;
        attachment_id: string | null;
        effective_audience: Projection;
        status: string;
        catalogue_revision: string;
        total_regions: number;
        total_lines: number;
        processed_lines: number;
        verified_count: number;
        clarification_count: number;
        unmatched_count: number;
        failed_count: number;
        manifest: Record<string, unknown>;
        summary_text: string | null;
        created_by: string | null;
        created_at: string;
        updated_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT id, thread_id, turn_id, attachment_id, effective_audience, status, catalogue_revision,
                   total_regions, total_lines, processed_lines, verified_count, clarification_count,
                   unmatched_count, failed_count, manifest, summary_text, created_by, created_at, updated_at, completed_at
            FROM rfq_jobs
            WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      ),
    );
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
    if (actor && !actor.canViewAll && row.created_by !== actor.userId) {
      throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
    }
    if (effectiveAudience === 'buyer' && row.effective_audience === 'internal') {
      throw apiError(HttpStatus.FORBIDDEN, 'internal_rfq_denied', 'Your role cannot view an internal-scope RFQ ledger.');
    }
    return {
      id: row.id,
      threadId: row.thread_id,
      turnId: row.turn_id,
      attachmentId: row.attachment_id,
      effectiveAudience: row.effective_audience,
      status: row.status,
      catalogueRevision: row.catalogue_revision,
      totalRegions: row.total_regions,
      totalLines: row.total_lines,
      processedLines: row.processed_lines,
      verifiedCount: row.verified_count,
      clarificationCount: row.clarification_count,
      unmatchedCount: row.unmatched_count,
      failedCount: row.failed_count,
      manifest: row.manifest,
      summaryText: row.summary_text,
      createdBy: row.created_by,
      isOwnJob: actor ? row.created_by === actor.userId : true,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
    };
  }

  async listLines(
    ws: string,
    rfqJobId: string,
    effectiveAudience: Projection,
    input: { status?: string; page: number; pageSize: number },
    actor?: ConversationActorScope,
  ) {
    await this.getJob(ws, rfqJobId, effectiveAudience, actor);
    const page = Math.max(1, input.page);
    const pageSize = Math.min(200, Math.max(1, input.pageSize));
    const offset = (page - 1) * pageSize;

    return this.database.withTenant(ws, async (tx) => {
      const totalRow = await one<{ n: number }>(
        tx,
        sql`WITH latest AS (
              SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
              FROM rfq_line_results
              WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
              ORDER BY rfq_line_id, revision DESC
            )
            SELECT count(*)::int AS n FROM latest
            ${input.status ? sql`WHERE status = ${input.status}` : sql``}`,
      );
      const rows = await q<{
        line_id: string;
        line_ordinal: number;
        line_key: string;
        sheet_name: string | null;
        page_number: number | null;
        row_ordinal: number | null;
        raw_text: string;
        extracted_code: string | null;
        extracted_description: string;
        quantity: string | null;
        unit: string | null;
        requested_tier: string | null;
        is_duplicate: boolean;
        status: string;
        route_used: string | null;
        candidate_entity_id: string | null;
        candidate_code: string | null;
        candidate_title: string | null;
        candidates: unknown;
        commercial_summary: Record<string, unknown>;
        verdict: string;
        missing_data: string[];
        next_action: string | null;
        evidence_refs: unknown;
        revision: number;
      }>(
        tx,
        sql`WITH latest AS (
              SELECT DISTINCT ON (rfq_line_id) *
              FROM rfq_line_results
              WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
              ORDER BY rfq_line_id, revision DESC
            )
            SELECT l.id AS line_id, l.line_ordinal, l.line_key, l.sheet_name, l.page_number, l.row_ordinal,
                   l.raw_text, l.extracted_code, l.extracted_description, l.quantity, l.unit, l.requested_tier,
                   l.is_duplicate, r.status, r.route_used, r.candidate_entity_id, r.candidate_code,
                   r.candidate_title, r.candidates, r.commercial_summary, r.verdict, r.missing_data,
                   r.next_action, r.evidence_refs, r.revision
            FROM rfq_lines l
            JOIN latest r ON r.rfq_line_id = l.id
            WHERE l.workspace_id = ${ws} AND l.rfq_job_id = ${rfqJobId}
              ${input.status ? sql`AND r.status = ${input.status}` : sql``}
            ORDER BY l.line_ordinal ASC
            LIMIT ${pageSize} OFFSET ${offset}`,
      );
      return {
        total: totalRow?.n ?? 0,
        page,
        pageSize,
        items: rows.map((r) => ({
          lineId: r.line_id,
          lineOrdinal: r.line_ordinal,
          lineKey: r.line_key,
          sheetName: r.sheet_name,
          pageNumber: r.page_number,
          rowOrdinal: r.row_ordinal,
          rawText: r.raw_text,
          extractedCode: r.extracted_code,
          extractedDescription: r.extracted_description,
          quantity: r.quantity,
          unit: r.unit,
          requestedTier: r.requested_tier,
          isDuplicate: r.is_duplicate,
          status: r.status,
          routeUsed: r.route_used,
          candidateEntityId: r.candidate_entity_id,
          candidateCode: r.candidate_code,
          candidateTitle: r.candidate_title,
          candidates: r.candidates,
          commercialSummary: r.commercial_summary,
          verdict: r.verdict,
          missingData: r.missing_data ?? [],
          nextAction: r.next_action,
          evidenceRefs: r.evidence_refs,
          revision: r.revision,
        })),
      };
    });
  }

  private async assertRfqWriteAccess(ws: string, userId: string, rfqJobId: string, canViewAll = false) {
    const row = await this.database.withTenant(ws, (tx) =>
      one<{ id: string; created_by: string | null }>(
        tx,
        sql`SELECT id, created_by FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      ),
    );
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
    if (row.created_by !== userId) {
      if (canViewAll) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          'rfq_read_only',
          'You have read-only visibility into teammate RFQ jobs.',
        );
      }
      throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
    }
  }

  async cancel(ws: string, userId: string, rfqJobId: string, canViewAll = false) {
    await this.assertRfqWriteAccess(ws, userId, rfqJobId, canViewAll);
    await this.database.withTenant(
      ws,
      async (tx) => {
        await tx.execute(sql`
          UPDATE rfq_jobs SET status = 'cancelled', cancelled_at = now(), updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${rfqJobId} AND status IN ('queued','running')`);
        await tx.execute(sql`
          UPDATE knowledge_jobs SET status = 'cancelled', finished_at = now()
          WHERE workspace_id = ${ws} AND ref_id = ${rfqJobId} AND kind = 'process_rfq' AND status = 'queued'`);
        await audit(tx, { workspaceId: ws, userId, action: 'rfq.job.cancelled', targetType: 'rfq_job', targetId: rfqJobId });
      },
      { userId },
    );
    return { cancelled: true, rfqJobId };
  }

  async retryFailed(
    ws: string,
    userId: string,
    rfqJobId: string,
    canViewAll = false,
    options?: { includeUnmatched?: boolean; lineIds?: string[] },
  ) {
    await this.assertRfqWriteAccess(ws, userId, rfqJobId, canViewAll);
    const nextRev = await this.database.withTenant(
      ws,
      async (tx) => {
        const revRow = await one<{ max_rev: number }>(
          tx,
          sql`SELECT COALESCE(max(revision), 1)::int AS max_rev FROM rfq_line_results WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}`,
        );
        const next = (revRow?.max_rev ?? 1) + 1;
        let retried: Array<{ rfq_line_id: string }> = [];
        if (options?.lineIds?.length) {
          retried = await q<{ rfq_line_id: string }>(
            tx,
            sql`WITH latest AS (
                  SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                  FROM rfq_line_results
                  WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                  ORDER BY rfq_line_id, revision DESC
                )
                INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
                SELECT ${ws}, ${rfqJobId}, rfq_line_id, 'primary', ${next}, 'pending', 'pending'
                FROM latest
                WHERE rfq_line_id = ANY(${uuidArray(options.lineIds)})
                  AND status IN ('failed','no_verified_match','clarification_needed')
                RETURNING rfq_line_id`,
          );
        } else if (options?.includeUnmatched === true) {
          retried = await q<{ rfq_line_id: string }>(
            tx,
            sql`WITH latest AS (
                  SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                  FROM rfq_line_results
                  WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                  ORDER BY rfq_line_id, revision DESC
                )
                INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
                SELECT ${ws}, ${rfqJobId}, rfq_line_id, 'primary', ${next}, 'pending', 'pending'
                FROM latest WHERE status IN ('failed','no_verified_match')
                RETURNING rfq_line_id`,
          );
        } else {
          // Retry ONLY failed lines first so verified, ambiguous, and unmatched lines stay untouched.
          retried = await q<{ rfq_line_id: string }>(
            tx,
            sql`WITH latest AS (
                  SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                  FROM rfq_line_results
                  WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                  ORDER BY rfq_line_id, revision DESC
                )
                INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
                SELECT ${ws}, ${rfqJobId}, rfq_line_id, 'primary', ${next}, 'pending', 'pending'
                FROM latest WHERE status = 'failed'
                RETURNING rfq_line_id`,
          );
          if (!retried.length && options?.includeUnmatched !== false) {
            retried = await q<{ rfq_line_id: string }>(
              tx,
              sql`WITH latest AS (
                    SELECT DISTINCT ON (rfq_line_id) rfq_line_id, status
                    FROM rfq_line_results
                    WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
                    ORDER BY rfq_line_id, revision DESC
                  )
                  INSERT INTO rfq_line_results (workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, verdict)
                  SELECT ${ws}, ${rfqJobId}, rfq_line_id, 'primary', ${next}, 'pending', 'pending'
                  FROM latest WHERE status = 'no_verified_match'
                  RETURNING rfq_line_id`,
            );
          }
        }
        if (!retried.length) return 0;
        await tx.execute(sql`UPDATE rfq_jobs SET status = 'queued', cancelled_at = NULL, updated_at = now() WHERE workspace_id = ${ws} AND id = ${rfqJobId}`);
        await this.jobs.enqueue(tx, {
          workspaceId: ws,
          kind: 'process_rfq',
          refId: rfqJobId,
          dedupeKey: `rfq:${rfqJobId}:v${next}`,
          payload: { rfqJobId, revision: next },
        });
        return retried.length;
      },
      { userId },
    );
    if (nextRev > 0) this.jobs.wake();
    return { retriedLines: nextRev, rfqJobId };
  }

  async exportCsv(
    ws: string,
    rfqJobId: string,
    effectiveAudience: Projection,
    actor?: ConversationActorScope,
  ): Promise<{ fileName: string; csv: string }> {
    const job = await this.getJob(ws, rfqJobId, effectiveAudience, actor);
    const rows = await this.database.withTenant(ws, (tx) =>
      q<{
        line_ordinal: number;
        line_key: string;
        extracted_code: string | null;
        extracted_description: string;
        quantity: string | null;
        unit: string | null;
        status: string;
        candidate_code: string | null;
        candidate_title: string | null;
        commercial_summary: Record<string, unknown>;
        verdict: string;
        missing_data: string[];
        next_action: string | null;
      }>(
        tx,
        sql`WITH latest AS (
              SELECT DISTINCT ON (rfq_line_id) *
              FROM rfq_line_results
              WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
              ORDER BY rfq_line_id, revision DESC
            )
            SELECT l.line_ordinal, l.line_key, l.extracted_code, l.extracted_description, l.quantity, l.unit,
                   r.status, r.candidate_code, r.candidate_title, r.commercial_summary, r.verdict,
                   r.missing_data, r.next_action
            FROM rfq_lines l
            JOIN latest r ON r.rfq_line_id = l.id
            WHERE l.workspace_id = ${ws} AND l.rfq_job_id = ${rfqJobId}
            ORDER BY l.line_ordinal ASC`,
      ),
    );

    const header = [
      'Line #',
      'Source Coordinate',
      'Requested Code',
      'Requested Description',
      'Quantity',
      'Unit',
      'Status',
      'Matched SKU',
      'Matched Offering',
      'Unit Price',
      'Currency',
      'Line Total',
      'Stock Status',
      'Verdict',
      'Missing Data',
      'Next Action',
    ];
    const lines = [header.map(sanitizeCsvCell).join(',')];
    for (const r of rows) {
      const c = r.commercial_summary ?? {};
      lines.push(
        [
          r.line_ordinal,
          r.line_key,
          r.extracted_code ?? '',
          r.extracted_description,
          r.quantity ?? '',
          r.unit ?? '',
          r.status,
          r.candidate_code ?? '',
          r.candidate_title ?? '',
          c.unitPrice ?? '',
          c.currency ?? '',
          c.lineTotal ?? '',
          c.stockStatus ?? '',
          r.verdict,
          (r.missing_data ?? []).join('; '),
          r.next_action ?? '',
        ]
          .map(sanitizeCsvCell)
          .join(','),
      );
    }

    return {
      fileName: `rfq-${job.id.slice(0, 8)}-ledger.csv`,
      csv: lines.join('\r\n'),
    };
  }

  async listAttachments(ws: string, rfqJobId: string, effectiveAudience: Projection, actor?: ConversationActorScope) {
    await this.getJob(ws, rfqJobId, effectiveAudience, actor);
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        attachment_id: string;
        ordinal: number;
        file_name: string;
        format: string;
        file_hash: string;
        status: string;
        regions_count: number;
        lines_count: number;
        unreadable_count: number;
        ocr_status: string;
        error_message: string | null;
        manifest_json: Record<string, unknown>;
        created_at: string;
      }>(
        tx,
        sql`SELECT id, attachment_id, ordinal, file_name, format, file_hash, status,
                   regions_count, lines_count, unreadable_count, ocr_status, error_message, manifest_json, created_at
            FROM rfq_job_attachments
            WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}
            ORDER BY ordinal ASC`,
      ),
    );
  }

  async patchLineDecision(
    ws: string,
    userId: string,
    rfqJobId: string,
    lineId: string,
    effectiveAudience: Projection,
    input: {
      quantity?: string | null;
      selectedEntityId?: string | null;
      exclude?: boolean;
      note?: string | null;
    },
    canViewAll = false,
  ) {
    await this.assertRfqWriteAccess(ws, userId, rfqJobId, canViewAll);
    await this.getJob(ws, rfqJobId, effectiveAudience, { userId, canViewAll });
    return this.database.withTenant(
      ws,
      async (tx) => {
        const line = await one<{
          id: string;
          extracted_code: string | null;
          quantity: string | null;
          unit: string | null;
          requested_tier: string | null;
          extracted_description: string;
        }>(
          tx,
          sql`SELECT id, extracted_code, quantity, unit, requested_tier, extracted_description
              FROM rfq_lines
              WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId} AND id = ${lineId}
              FOR UPDATE`,
        );
        if (!line) throw apiError(HttpStatus.NOT_FOUND, 'rfq_line_not_found', 'RFQ line not found.');

        const nextQty = input.quantity !== undefined ? input.quantity : line.quantity;
        if (input.quantity !== undefined) {
          await tx.execute(
            sql`UPDATE rfq_lines SET quantity = ${nextQty} WHERE workspace_id = ${ws} AND id = ${lineId}`,
          );
        }

        const latest = await one<{
          revision: number;
          status: string;
          route_used: string | null;
          candidate_entity_id: string | null;
          candidate_code: string | null;
          candidate_title: string | null;
          candidates: unknown[];
          commercial_summary: Record<string, unknown>;
          verdict: string;
          missing_data: string[];
          next_action: string | null;
          evidence_refs: unknown[];
        }>(
          tx,
          sql`SELECT revision, status, route_used, candidate_entity_id, candidate_code, candidate_title,
                     candidates, commercial_summary, verdict, missing_data, next_action, evidence_refs
              FROM rfq_line_results
              WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId} AND rfq_line_id = ${lineId}
              ORDER BY revision DESC LIMIT 1`,
        );

        const nextRev = (latest?.revision ?? 0) + 1;
        let entityId = latest?.candidate_entity_id ?? null;
        let entityCode = latest?.candidate_code ?? null;
        let entityTitle = latest?.candidate_title ?? null;
        let status = latest?.status ?? 'clarification_needed';
        let verdict = latest?.verdict ?? 'human_updated';
        const missingData = new Set<string>(latest?.missing_data ?? []);
        let commercialSummary: Record<string, unknown> = { ...(latest?.commercial_summary ?? {}), quantity: nextQty };
        let evidenceRefs: unknown[] = latest?.evidence_refs ?? [];

        let nextAction: string | null = null;

        if (input.exclude) {
          status = 'clarification_needed';
          verdict = 'excluded_by_user';
          commercialSummary = { ...commercialSummary, excluded: true, note: input.note ?? null };
          nextAction = 'Excluded from RFQ by reviewer';
        } else if (input.selectedEntityId || (input.quantity !== undefined && entityId) || (input.exclude === false && entityId)) {
          // Phase 1.4: Unified authoritative re-evaluation for BOTH human selection AND quantity edits!
          // Never simply multiply an old unit price on quantity change, and never upgrade to verified
          // solely because a price exists when stock/capacity or tier eligibility fails.
          const targetEntityId = input.selectedEntityId ?? entityId!;
          const snap = await this.retrieval.getEntitySnapshot(ws, targetEntityId, effectiveAudience);
          if (!snap) {
            throw apiError(HttpStatus.NOT_FOUND, 'entity_not_found', 'Selected catalog entity is not available in this scope.');
          }
          entityId = snap.entity.id;
          entityCode = snap.entity.entity_key;
          entityTitle = snap.entity.title;

          const priceOutcome = selectEligiblePriceObservations(
            snap.observations
              .filter((o) => o.kind === 'price')
              .map((o) => ({
                valueState: o.valueState,
                amount: o.amount,
                currency: o.currency,
                basis: o.basis,
                priceListScope: o.scope,
                minQuantity: o.minQuantity,
                validFrom: o.validFrom,
                validTo: o.validTo,
                observedAt: o.observedAt ?? null,
                evidenceId: o.evidenceId,
              })),
            {
              asOfMs: Date.now(),
              requestedQty: nextQty ? new Decimal(nextQty) : null,
              buyerScope: line.requested_tier ?? null,
            },
          );
          const chosenPrice = priceOutcome.status === 'resolved' ? priceOutcome.chosen : null;
          const chosenAmount = priceOutcome.status === 'resolved' ? priceOutcome.effectiveAmount : null;
          const lineTotal =
            chosenAmount && nextQty
              ? new Decimal(chosenAmount).times(new Decimal(nextQty)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
              : null;

          // Compute cumulative pool demand from all OTHER non-excluded lines in this RFQ targeting this entityId
          const otherPoolRows = await q<{ qty: string | null }>(
            tx,
            sql`WITH latest_other AS (
                  SELECT DISTINCT ON (rfq_line_id) rfq_line_id, candidate_entity_id, commercial_summary, status
                  FROM rfq_line_results
                  WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId} AND rfq_line_id <> ${lineId}
                  ORDER BY rfq_line_id, revision DESC
                )
                SELECT l.quantity AS qty
                FROM latest_other o
                JOIN rfq_lines l ON l.workspace_id = ${ws} AND l.id = o.rfq_line_id
                WHERE o.candidate_entity_id = ${entityId}
                  AND o.status = 'verified'
                  AND COALESCE((o.commercial_summary->>'excluded')::boolean, false) = false`,
          );
          let otherAllocated = new Decimal(0);
          for (const row of otherPoolRows) {
            if (row.qty) {
              try {
                const d = new Decimal(row.qty);
                if (d.isFinite() && d.gt(0)) otherAllocated = otherAllocated.plus(d);
              } catch {
                // ignore malformed qty
              }
            }
          }

          const stockObs =
            snap.observations.find((o) => o.kind === 'stock_sellable') ??
            snap.observations.find((o) => o.kind === 'stock_physical') ??
            null;
          const stockEval = evaluateStockFulfillment({
            stock: stockObs
              ? {
                  kind: stockObs.kind,
                  state: stockObs.valueState,
                  quantity: stockObs.valueState === 'zero' ? '0' : stockObs.quantity,
                  unit: stockObs.unit,
                  location: stockObs.location,
                  reservationsDeducted: stockObs.reservationsDeducted,
                  observedAt: stockObs.observedAt ?? null,
                  evidenceId: stockObs.evidenceId,
                }
              : null,
            requestedQty: nextQty,
            previouslyAllocatedQty: otherAllocated,
          });

          missingData.delete('candidate_disambiguation');
          missingData.delete('catalog_match');
          missingData.delete('unknown_explicit_code');
          missingData.delete('price_missing');
          missingData.delete('price_stale');
          missingData.delete('price_conflicting');
          missingData.delete('stock_insufficient');
          missingData.delete('sellable_stock_unverified_on_hand_only');

          if (priceOutcome.status === 'ineligible') missingData.add(`price_${priceOutcome.reasonCode}`);
          else if (priceOutcome.status === 'stale') missingData.add('price_stale');
          else if (priceOutcome.status === 'conflicting') missingData.add('price_conflicting');
          else if (!chosenPrice) missingData.add('price_missing');

          const isService = snap.entity.entity_kind === 'service_offering';
          const hasStockBlocker =
            !isService && Boolean(nextQty) && (stockEval.status === 'insufficient' || stockEval.status === 'on_hand_only');
          if (!isService && nextQty && stockEval.status === 'insufficient') missingData.add('stock_insufficient');
          if (!isService && nextQty && stockEval.status === 'on_hand_only') {
            missingData.add('sellable_stock_unverified_on_hand_only');
          }

          if (chosenPrice && !hasStockBlocker) {
            status = 'verified';
            verdict = input.selectedEntityId ? 'human_selected_verified' : 'verified_match';
            nextAction = null;
          } else if (chosenPrice && stockEval.status === 'insufficient' && nextQty) {
            status = 'clarification_needed';
            verdict = 'verified_price_stock_short';
            nextAction = formatStockShortfallPrompt({
              unitPrice: chosenAmount,
              currency: chosenPrice.currency ?? null,
              basis: chosenPrice.basis ?? null,
              available: stockEval.availableForLine ?? stockObs?.quantity ?? '0',
              requested: nextQty,
              unit: stockObs?.unit ?? line.unit,
            });
          } else if (chosenPrice && stockEval.status === 'on_hand_only') {
            status = 'clarification_needed';
            verdict = 'verified_price_on_hand_stock_only';
            nextAction = 'Verify sellable stock (physical on-hand only)';
          } else {
            status = 'clarification_needed';
            verdict = priceOutcome.status === 'ineligible' ? `price_ineligible_${priceOutcome.reasonCode}` : 'human_selected_price_missing';
            nextAction = priceOutcome.status === 'ineligible' ? priceOutcome.reason : 'Confirm unit price before quoting';
          }

          commercialSummary = {
            ...commercialSummary,
            unitPrice: chosenAmount,
            currency: chosenPrice?.currency ?? null,
            basis: chosenPrice?.basis ?? null,
            scope: chosenPrice?.priceListScope ?? null,
            quantity: nextQty,
            lineTotal,
            stockQuantity: stockObs?.quantity ?? null,
            availableForLine: stockEval.availableForLine,
            cumulativeDemand: stockEval.cumulativeDemand,
            shortfallQuantity: stockEval.shortfall,
            stockStatus: isService ? 'service_not_applicable' : nextQty ? stockEval.status : 'unknown',
            excluded: false,
            note: input.note ?? null,
            ...(input.selectedEntityId
              ? {
                  acceptedBy: userId,
                  acceptedAt: new Date().toISOString(),
                  requestedCode: line.extracted_code,
                  suggestedAlternative: false,
                }
              : {}),
          };
          evidenceRefs = [
            ...(chosenPrice?.evidenceId ? [{ evidenceId: chosenPrice.evidenceId, field: 'price' }] : []),
            ...(stockObs?.evidenceId ? [{ evidenceId: stockObs.evidenceId, field: 'stock' }] : []),
            ...(snap.entity.evidence_id ? [{ evidenceId: snap.entity.evidence_id, field: 'entity' }] : []),
          ];
        }

        await tx.execute(sql`
          INSERT INTO rfq_line_results (
            workspace_id, rfq_job_id, rfq_line_id, requirement_key, revision, status, route_used,
            candidate_entity_id, candidate_code, candidate_title, candidates, commercial_summary,
            verdict, missing_data, next_action, evidence_refs
          ) VALUES (
            ${ws}, ${rfqJobId}, ${lineId}, 'primary', ${nextRev}, ${status}, 'human_override',
            ${entityId}, ${entityCode}, ${entityTitle}, ${JSON.stringify(latest?.candidates ?? [])}::jsonb,
            ${JSON.stringify(commercialSummary)}::jsonb, ${verdict},
            ${sql`ARRAY[${missingData.size ? sql.join([...missingData].map((m) => sql`${m}`), sql`, `) : sql``}]::text[]`},
            ${nextAction ?? (status === 'verified' ? null : 'Confirm missing commercial fields')},
            ${JSON.stringify(evidenceRefs)}::jsonb
          )`);

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'rfq.line.updated',
          targetType: 'rfq_line',
          targetId: lineId,
          metadata: { rfqJobId, revision: nextRev, selectedEntityId: entityId, quantity: nextQty, exclude: Boolean(input.exclude) },
        });

        return {
          rfqJobId,
          lineId,
          revision: nextRev,
          status,
          candidateEntityId: entityId,
          candidateCode: entityCode,
          candidateTitle: entityTitle,
          commercialSummary,
          verdict,
          missingData: [...missingData],
        };
      },
      { userId },
    );
  }
}
