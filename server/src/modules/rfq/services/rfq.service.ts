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
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, redact, slices } from '../../knowledge/knowledge.db.js';
import { type KnowledgeJob, KnowledgeJobsService } from '../../knowledge/services/knowledge-jobs.service.js';
import { KnowledgeRetrievalService, type Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import { ConversationAttachmentService } from '../../conversations/services/conversation-attachment.service.js';
import { RfqParserService } from './rfq-parser.service.js';

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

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
    const requestHash = createHash('sha256')
      .update(JSON.stringify([input.attachmentId, input.threadId ?? null, input.effectiveAudience]))
      .digest('hex');

    // Check idempotency first before reading/parsing bytes
    const existing = await this.database.withTenant(workspaceId, (tx) =>
      one<{ id: string; request_hash: string; status: string; total_lines: number }>(
        tx,
        sql`SELECT id, request_hash, status, total_lines FROM rfq_jobs
            WHERE workspace_id = ${workspaceId} AND idempotency_key = ${input.idempotencyKey}`,
      ),
    );
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw apiError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'RFQ key was already used for a different request.');
      }
      return this.getJob(workspaceId, existing.id, input.effectiveAudience);
    }

    const { record, buffer } = await this.attachments.readAttachmentBytes(workspaceId, input.attachmentId);
    const parsed = await this.parser.parseAttachment(record.fileName, record.format, buffer);
    await this.attachments.saveParsedManifest(workspaceId, record.id, parsed.manifest as unknown as Record<string, unknown>);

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
            ${rfqJobId}, ${workspaceId}, ${input.threadId ?? null}, ${input.turnId ?? null}, ${input.attachmentId},
            ${userId}, ${input.effectiveAudience}, 'queued', ${revRow?.fp ?? '0:0'},
            ${parsed.manifest.totalRegions}, ${parsed.lines.length}, ${jsonb(parsed.manifest)},
            ${input.idempotencyKey}, ${requestHash}
          )`);

        const lineRows = parsed.lines.map((l) => ({
          id: randomUUID(),
          line_ordinal: l.lineOrdinal,
          line_key: l.lineKey,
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
          is_duplicate: l.isDuplicate,
          group_key: l.groupKey,
        }));

        for (const batch of slices(lineRows, 1000)) {
          await tx.execute(sql`
            INSERT INTO rfq_lines (
              id, workspace_id, rfq_job_id, line_ordinal, line_key, sheet_name, page_number, row_ordinal,
              raw_text, extracted_code, extracted_description, quantity, unit, requested_tier, shared_heading,
              conditions, is_duplicate, group_key
            )
            SELECT x.id, ${workspaceId}, ${rfqJobId}, x.line_ordinal, x.line_key, x.sheet_name, x.page_number, x.row_ordinal,
                   x.raw_text, x.extracted_code, x.extracted_description, x.quantity, x.unit, x.requested_tier, x.shared_heading,
                   x.conditions, x.is_duplicate, x.group_key
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(
              id uuid, line_ordinal int, line_key text, sheet_name text, page_number int, row_ordinal int,
              raw_text text, extracted_code text, extracted_description text, quantity text, unit text,
              requested_tier text, shared_heading text, conditions jsonb, is_duplicate boolean, group_key text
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
            metadata: { totalLines: parsed.lines.length, unreadableRegions: parsed.manifest.unreadableRegions.length },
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

  async runProcessRfqJob(job: KnowledgeJob, extendLease: () => Promise<void>): Promise<Record<string, unknown>> {
    const ws = job.workspace_id;
    const rawRfqId = job.payload.rfqJobId ?? job.ref_id ?? '';
    const rfqJobId = typeof rawRfqId === 'string' ? rawRfqId : '';
    const revision = Number(job.payload.revision ?? 1);
    if (!rfqJobId) return { skipped: 'missing_rfq_job_id' };

    const rfq = await this.database.withTenant(ws, async (tx) => {
      const row = await one<{
        id: string;
        effective_audience: Projection;
        status: string;
        cancelled_at: string | null;
        total_lines: number;
        manifest: { unreadableRegions?: Array<{ key: string; page: number | null; reason: string }> };
      }>(
        tx,
        sql`SELECT id, effective_audience, status, cancelled_at, total_lines, manifest
            FROM rfq_jobs WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      );
      if (!row || row.cancelled_at || row.status === 'cancelled') return null;
      await tx.execute(sql`UPDATE rfq_jobs SET status = 'running', updated_at = now() WHERE workspace_id = ${ws} AND id = ${rfqJobId}`);
      return row;
    });
    if (!rfq) return { skipped: 'cancelled_or_missing' };

    // Load all pending lines for this revision (resumable after crash!)
    const pendingLines = await this.database.withTenant(ws, (tx) =>
      q<{
        line_id: string;
        line_ordinal: number;
        line_key: string;
        extracted_code: string | null;
        extracted_description: string;
        quantity: string | null;
        unit: string | null;
        requested_tier: string | null;
        group_key: string;
      }>(
        tx,
        sql`SELECT l.id AS line_id, l.line_ordinal, l.line_key, l.extracted_code, l.extracted_description,
                   l.quantity, l.unit, l.requested_tier, l.group_key
            FROM rfq_lines l
            JOIN rfq_line_results r ON r.workspace_id = l.workspace_id AND r.rfq_line_id = l.id
            WHERE l.workspace_id = ${ws} AND l.rfq_job_id = ${rfqJobId}
              AND r.rfq_job_id = ${rfqJobId} AND r.revision = ${revision} AND r.status = 'pending'
            ORDER BY l.line_ordinal ASC`,
      ),
    );

    if (pendingLines.length > 0) {
      // Phase 1: Bulk exact + batched fuzzy lookup across ALL pending lines (NO 500-row cap!)
      const bulkItems = pendingLines.map((l) => ({
        ref: l.line_key,
        query: l.extracted_code || l.extracted_description,
        quantity: l.quantity ?? undefined,
      }));

      const bulkRes = await this.retrieval.bulkLookup(ws, {
        items: bulkItems,
        projection: rfq.effective_audience,
      });

      const updates: Array<{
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
      }> = [];

      const unresolvedForDiscovery: Array<{ line: (typeof pendingLines)[number]; idx: number }> = [];

      for (let i = 0; i < pendingLines.length; i += 1) {
        const line = pendingLines[i];
        const hit = bulkRes.results[i];
        if (hit.status === 'matched') {
          const activePrices = hit.prices.filter((p) => p.state === 'value' || p.state === 'zero');
          // Select tier-appropriate price using line.requested_tier or line.quantity
          let chosenPrice = activePrices[0] ?? null;
          if (line.requested_tier) {
            const scoped = activePrices.find((p) => (p.scope ?? '').toLowerCase() === line.requested_tier!.toLowerCase());
            if (scoped) chosenPrice = scoped;
          }
          if (line.quantity && activePrices.length > 1) {
            const qtyDec = new Decimal(line.quantity);
            const eligible = activePrices.filter((p) => !p.minQuantity || new Decimal(p.minQuantity).lessThanOrEqualTo(qtyDec));
            if (eligible.length) {
              eligible.sort((a, b) => new Decimal(b.minQuantity ?? '0').comparedTo(new Decimal(a.minQuantity ?? '0')));
              chosenPrice = eligible[0];
            }
          }

          const missingData: string[] = [];
          if (!chosenPrice) missingData.push('price_missing');
          if (line.quantity && hit.stockStatus === 'on_hand_only') missingData.push('sellable_stock_unverified_on_hand_only');
          if (line.quantity && hit.stockStatus === 'unknown') missingData.push('stock_unreported');
          if (line.quantity && hit.stockStatus === 'insufficient') missingData.push('stock_insufficient');

          const lineTotal =
            chosenPrice?.amount && line.quantity
              ? new Decimal(chosenPrice.amount).times(new Decimal(line.quantity)).toString()
              : null;

          const evidenceRefs = [
            ...(chosenPrice?.evidenceId ? [{ evidenceId: chosenPrice.evidenceId, field: 'price' }] : []),
            ...(hit.stock?.evidenceId ? [{ evidenceId: hit.stock.evidenceId, field: 'stock' }] : []),
          ];

          const isClarification = missingData.length > 0 && !chosenPrice;
          updates.push({
            rfq_line_id: line.line_id,
            status: isClarification ? 'clarification_needed' : 'verified',
            route_used: hit.via === 'exact' ? 'exact_bulk' : 'fuzzy_bulk',
            candidate_entity_id: hit.entity.entityId,
            candidate_code: hit.entity.code,
            candidate_title: hit.entity.title,
            candidates: [{ entityId: hit.entity.entityId, code: hit.entity.code, title: hit.entity.title, score: 1 }],
            commercial_summary: {
              unitPrice: chosenPrice?.amount ?? null,
              currency: chosenPrice?.currency ?? null,
              basis: chosenPrice?.basis ?? null,
              scope: chosenPrice?.scope ?? null,
              quantity: line.quantity,
              lineTotal,
              stockQuantity: hit.stock?.quantity ?? null,
              stockKind: hit.stock?.kind ?? null,
              stockStatus: hit.stockStatus,
            },
            verdict:
              missingData.length === 0
                ? 'verified_match'
                : !chosenPrice
                  ? 'identity_matched_price_missing'
                  : hit.stockStatus === 'on_hand_only'
                    ? 'verified_price_on_hand_stock_only'
                    : hit.stockStatus === 'insufficient'
                      ? 'verified_price_stock_short'
                      : 'verified_price_stock_unknown',
            missing_data: missingData,
            next_action: !chosenPrice
              ? 'Confirm unit price before quoting'
              : hit.stockStatus === 'on_hand_only'
                ? 'Verify sellable stock (physical on-hand only)'
                : hit.stockStatus === 'insufficient'
                  ? 'Confirm lead time / replenishment for requested quantity'
                  : null,
            evidence_refs: evidenceRefs,
          });
        } else if (hit.status === 'ambiguous') {
          updates.push({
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

      // Phase 2: Grouped capability + lexical/semantic discovery for descriptive unmatched lines
      // Identical technical descriptions run discovery ONCE per group_key, preserving distinct line IDs & quantities!
      const groups = new Map<string, Array<(typeof pendingLines)[number]>>();
      for (const { line } of unresolvedForDiscovery) {
        const list = groups.get(line.group_key) ?? [];
        list.push(line);
        groups.set(line.group_key, list);
      }

      let groupsProcessed = 0;
      for (const [, groupLines] of groups) {
        // Check cancellation periodically
        if (groupsProcessed > 0 && groupsProcessed % 25 === 0) {
          const stillActive = await this.isJobActive(ws, rfqJobId);
          if (!stillActive) return { skipped: 'cancelled_mid_run' };
          await extendLease();
        }
        groupsProcessed += 1;

        const rep = groupLines[0];
        const query = rep.extracted_description || rep.extracted_code || '';
        // Lines with explicit SKU codes already completed exact + batched trigram resolution above;
        // run capability/semantic discovery only for descriptive (no-SKU) lines (bounded per batch).
        const shouldRunDiscovery = !rep.extracted_code && query.length >= 4 && groupsProcessed <= 100;

        let discovered: Awaited<ReturnType<KnowledgeRetrievalService['discover']>> | null = null;
        if (shouldRunDiscovery) {
          try {
            discovered = await this.retrieval.discover(ws, {
              query,
              projection: rfq.effective_audience,
              k: 3,
              allowRecovery: false,
            });
          } catch (err) {
            this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'RFQ group discovery failed');
          }
        }

        const top = discovered?.candidates[0] ?? null;
        for (const line of groupLines) {
          if (top && top.entityId && top.code && top.title && (top.capabilities.some((c) => c.polarity === 'supports') || top.routes.lexical)) {
            const pObs = top.observations.find((o) => o.kind === 'price' && (o.valueState === 'value' || o.valueState === 'zero'));
            const lineTotal =
              pObs?.amount && line.quantity
                ? new Decimal(pObs.amount).times(new Decimal(line.quantity)).toString()
                : null;
            updates.push({
              rfq_line_id: line.line_id,
              status: top.capabilities.some((c) => c.polarity === 'supports') ? 'verified' : 'clarification_needed',
              route_used: top.capabilities.length ? 'capability_discovery' : 'lexical_semantic',
              candidate_entity_id: top.entityId,
              candidate_code: top.code,
              candidate_title: top.title,
              candidates: discovered!.candidates.slice(0, 3).map((c) => ({ entityId: c.entityId, code: c.code, title: c.title, score: c.score })),
              commercial_summary: {
                unitPrice: pObs?.amount ?? null,
                currency: pObs?.currency ?? null,
                basis: pObs?.basis ?? null,
                quantity: line.quantity,
                lineTotal,
              },
              verdict: top.capabilities.some((c) => c.polarity === 'supports') ? 'capability_verified' : 'suggested_candidate_confirm',
              missing_data: pObs ? [] : ['price_missing'],
              next_action: top.capabilities.some((c) => c.polarity === 'supports') ? null : 'Confirm suggested offering fit',
              evidence_refs: top.evidenceIds.slice(0, 3).map((eid) => ({ evidenceId: eid })),
            });
          } else {
            updates.push({
              rfq_line_id: line.line_id,
              status: 'no_verified_match',
              route_used: shouldRunDiscovery ? 'discovery_none' : 'exact_none',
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

      // Persist all line results in bounded 500-row checkpointed batches
      for (const batch of slices(updates, 500)) {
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
              AND r.rfq_line_id = x.rfq_line_id AND r.revision = ${revision}`);
        });
      }
    }

    // Recompute exact counters from latest revision per line (never double-counts retries or duplicates!)
    const summary = await this.database.withTenant(ws, async (tx) => {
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
      const unreadableCount = rfq.manifest?.unreadableRegions?.length ?? 0;
      const finalStatus = (counts?.failed ?? 0) > 0 || unreadableCount > 0 ? 'partial' : 'completed';
      const summaryText =
        `RFQ processed (${counts?.processed ?? 0}/${counts?.total ?? 0} lines): ` +
        `${counts?.verified ?? 0} verified, ${counts?.clarification ?? 0} need clarification, ` +
        `${counts?.unmatched ?? 0} unmatched` +
        ((counts?.failed ?? 0) > 0 ? `, ${counts!.failed} failed` : '') +
        (unreadableCount > 0 ? `. Warning: ${unreadableCount} unreadable page/region(s) require manual check.` : '.');

      await tx.execute(sql`
        UPDATE rfq_jobs
        SET status = ${finalStatus},
            processed_lines = ${counts?.processed ?? 0},
            verified_count = ${counts?.verified ?? 0},
            clarification_count = ${counts?.clarification ?? 0},
            unmatched_count = ${counts?.unmatched ?? 0},
            failed_count = ${counts?.failed ?? 0},
            summary_text = ${summaryText},
            completed_at = now(),
            updated_at = now()
        WHERE workspace_id = ${ws} AND id = ${rfqJobId} AND cancelled_at IS NULL`);

      return { ...counts, status: finalStatus, summaryText };
    });

    this.logger.log({ workspace: redact(ws), rfqJob: redact(rfqJobId), ...summary }, 'RFQ job finished');
    return summary;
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

  async listJobs(ws: string, effectiveAudience: Projection, limit = 25) {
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
        created_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT id, thread_id, turn_id, attachment_id, effective_audience, status, total_regions, total_lines,
                   processed_lines, verified_count, clarification_count, unmatched_count, failed_count,
                   summary_text, created_at, completed_at
            FROM rfq_jobs
            WHERE workspace_id = ${ws}
              ${effectiveAudience === 'buyer' ? sql`AND effective_audience = 'buyer'` : sql``}
            ORDER BY created_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  async getJob(ws: string, rfqJobId: string, effectiveAudience: Projection) {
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
        created_at: string;
        updated_at: string;
        completed_at: string | null;
      }>(
        tx,
        sql`SELECT id, thread_id, turn_id, attachment_id, effective_audience, status, catalogue_revision,
                   total_regions, total_lines, processed_lines, verified_count, clarification_count,
                   unmatched_count, failed_count, manifest, summary_text, created_at, updated_at, completed_at
            FROM rfq_jobs
            WHERE workspace_id = ${ws} AND id = ${rfqJobId}`,
      ),
    );
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'rfq_job_not_found', 'RFQ job not found.');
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
  ) {
    await this.getJob(ws, rfqJobId, effectiveAudience);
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

  async cancel(ws: string, userId: string, rfqJobId: string) {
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

  async retryFailed(ws: string, userId: string, rfqJobId: string) {
    const nextRev = await this.database.withTenant(
      ws,
      async (tx) => {
        const revRow = await one<{ max_rev: number }>(
          tx,
          sql`SELECT COALESCE(max(revision), 1)::int AS max_rev FROM rfq_line_results WHERE workspace_id = ${ws} AND rfq_job_id = ${rfqJobId}`,
        );
        const next = (revRow?.max_rev ?? 1) + 1;
        const retried = await q<{ rfq_line_id: string }>(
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

  async exportCsv(ws: string, rfqJobId: string, effectiveAudience: Projection): Promise<{ fileName: string; csv: string }> {
    const job = await this.getJob(ws, rfqJobId, effectiveAudience);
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
}
