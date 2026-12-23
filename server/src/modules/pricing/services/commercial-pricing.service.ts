/**
 * Authoritative server-side commercial pricing, reusable human stock checks,
 * and persisted workspace tax/GST policy service.
 */
import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, jsonb, one, q, uuidArray } from '../../knowledge/knowledge.db.js';
import type { Projection } from '../../knowledge/services/knowledge-retrieval.service.js';
import {
  type PriceObservationCandidate,
  type PriceSelectionOutcome,
  type StockDecisionInput,
  type WorkspaceTaxSettingsInput,
  selectEligiblePriceObservations,
} from '../dto/pricing.contracts.js';

export interface StockCheckCardView {
  entityId: string;
  itemCode: string;
  itemTitle: string;
  entityKind: string;
  location: string;
  basis: 'available_to_sell' | 'physical_on_hand' | 'service_capacity';
  unit: string;
  requestedQuantity: string | null;
  availableQuantity: string | null;
  sourceKind: 'manual_staff' | 'erp_sync' | 'catalog_import' | 'unreported';
  verifiedBy: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  freshnessHours: number;
  isStale: boolean;
  erpConflictFlagged: boolean;
  erpAuthoritativeQuantity: string | null;
  revision: number;
  observationId: string | null;
  shortfallQuantity: string | null;
  shortfallOptions: string[];
}

export interface WorkspaceTaxSettingsView {
  workspaceId: string;
  configured: boolean;
  taxMode: string;
  defaultRate: string | null;
  taxLabel: string;
  taxInclusive: boolean;
  defaultCurrency: string | null;
  approvalThresholdAmount: string | null;
  requireManagerApproval: boolean;
  enforceSeparationOfDuties: boolean;
  revision: number;
  updatedAt: string | null;
}

@Injectable()
export class CommercialPricingService {
  private readonly taxSettingsCache = new Map<string, { expiresAt: number; value: WorkspaceTaxSettingsView }>();
  private static readonly TAX_CACHE_TTL_MS = 60_000;

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  /* -------------------------------------------- Authoritative Pricing -- */

  async resolveEntityPrice(
    ws: string,
    input: {
      entityId: string;
      projection: Projection;
      quantity?: string | null;
      buyerScope?: string | null;
      currency?: string | null;
      basis?: string | null;
      asOf?: string;
    },
  ): Promise<PriceSelectionOutcome & { entity: { entityId: string; code: string; title: string; kind: string; sourceVersionId: string } | null }> {
    const asOfMs = input.asOf ? new Date(input.asOf).getTime() : Date.now();
    const requestedQty = input.quantity ? new Decimal(input.quantity) : null;

    return this.database.withTenant(ws, async (tx) => {
      const entity = await one<{
        id: string;
        entity_key: string;
        title: string;
        entity_kind: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, e.entity_kind, e.source_version_id
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws} AND e.id = ${input.entityId}
              AND e.status = 'active' AND s.deleted_at IS NULL
              ${input.projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}`,
      );
      if (!entity) {
        return {
          status: 'missing' as const,
          reason: 'Item does not exist or is not visible in the current projection.',
          entity: null,
        };
      }

      const rows = await q<{
        value_state: string;
        amount: string | null;
        currency: string | null;
        basis: string | null;
        price_list_scope: string | null;
        min_quantity: string | null;
        valid_from: string | null;
        valid_to: string | null;
        observed_at: string;
        evidence_id: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT value_state, amount::text, currency, basis, price_list_scope, min_quantity::text,
                   valid_from, valid_to, observed_at, evidence_id, source_version_id
            FROM knowledge_commercial_observations o
            WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id}
              AND o.observation_kind = 'price' AND o.is_current
              ${input.projection === 'buyer' ? sql`AND o.visibility <> 'internal_only'` : sql``}
            ORDER BY o.observed_at DESC`,
      );

      const candidates: PriceObservationCandidate[] = rows.map((r) => ({
        valueState: r.value_state,
        amount: r.amount,
        currency: r.currency,
        basis: r.basis,
        priceListScope: r.price_list_scope,
        minQuantity: r.min_quantity,
        validFrom: r.valid_from,
        validTo: r.valid_to,
        observedAt: r.observed_at,
        evidenceId: r.evidence_id,
        sourceVersionId: r.source_version_id,
      }));

      const outcome = selectEligiblePriceObservations(candidates, {
        asOfMs,
        requestedQty,
        buyerScope: input.buyerScope ?? null,
        requestedCurrency: input.currency ?? null,
        requestedBasis: input.basis ?? null,
      });

      return {
        ...outcome,
        entity: {
          entityId: entity.id,
          code: entity.entity_key,
          title: entity.title,
          kind: entity.entity_kind,
          sourceVersionId: entity.source_version_id,
        },
      };
    });
  }

  /**
   * Set-based batch price resolution for multi-line quotes & RFQs (eliminates N+1 per-line DB queries
   * while preserving identical tenant, projection, quantity-tier, buyer-scope, and freshness semantics).
   */
  async resolveEntityPricesBulk(
    ws: string,
    input: {
      projection: Projection;
      asOf?: string;
      items: Array<{
        key: string;
        entityId: string;
        quantity?: string | null;
        buyerScope?: string | null;
        currency?: string | null;
        basis?: string | null;
      }>;
    },
  ): Promise<
    Map<
      string,
      PriceSelectionOutcome & {
        entity: { entityId: string; code: string; title: string; kind: string; sourceVersionId: string } | null;
      }
    >
  > {
    const out = new Map<
      string,
      PriceSelectionOutcome & {
        entity: { entityId: string; code: string; title: string; kind: string; sourceVersionId: string } | null;
      }
    >();
    if (!input.items.length) return out;
    const asOfMs = input.asOf ? new Date(input.asOf).getTime() : Date.now();
    const uniqueIds = [...new Set(input.items.map((i) => i.entityId))];

    const { entityMap, obsByEntity } = await this.database.withTenant(ws, async (tx) => {
      const entities = await q<{
        id: string;
        entity_key: string;
        title: string;
        entity_kind: string;
        source_version_id: string;
      }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, e.entity_kind, e.source_version_id
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws} AND e.id = ANY(${uuidArray(uniqueIds)})
              AND e.status = 'active' AND s.deleted_at IS NULL
              ${input.projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}`,
      );
      const eMap = new Map(entities.map((e) => [e.id, e]));
      const liveIds = entities.map((e) => e.id);
      const rows = liveIds.length
        ? await q<{
            entity_id: string;
            value_state: string;
            amount: string | null;
            currency: string | null;
            basis: string | null;
            price_list_scope: string | null;
            min_quantity: string | null;
            valid_from: string | null;
            valid_to: string | null;
            observed_at: string | null;
            evidence_id: string;
            source_version_id: string;
          }>(
            tx,
            sql`SELECT entity_id, value_state, amount::text, currency, basis, price_list_scope, min_quantity::text,
                       valid_from, valid_to, observed_at, evidence_id, source_version_id
                FROM knowledge_commercial_observations o
                WHERE o.workspace_id = ${ws} AND o.entity_id = ANY(${uuidArray(liveIds)})
                  AND o.observation_kind = 'price' AND o.is_current
                  ${input.projection === 'buyer' ? sql`AND o.visibility <> 'internal_only'` : sql``}
                ORDER BY o.observed_at DESC`,
          )
        : [];
      const oMap = new Map<string, PriceObservationCandidate[]>();
      for (const r of rows) {
        const list = oMap.get(r.entity_id) ?? [];
        list.push({
          valueState: r.value_state,
          amount: r.amount,
          currency: r.currency,
          basis: r.basis,
          priceListScope: r.price_list_scope,
          minQuantity: r.min_quantity,
          validFrom: r.valid_from,
          validTo: r.valid_to,
          observedAt: r.observed_at,
          evidenceId: r.evidence_id,
          sourceVersionId: r.source_version_id,
        });
        oMap.set(r.entity_id, list);
      }
      return { entityMap: eMap, obsByEntity: oMap };
    });

    for (const item of input.items) {
      const entity = entityMap.get(item.entityId);
      if (!entity) {
        out.set(item.key, {
          status: 'missing',
          reason: 'Item does not exist or is not visible in the current projection.',
          entity: null,
        });
        continue;
      }
      const requestedQty = item.quantity ? new Decimal(item.quantity) : null;
      const outcome = selectEligiblePriceObservations(obsByEntity.get(entity.id) ?? [], {
        asOfMs,
        requestedQty,
        buyerScope: item.buyerScope ?? null,
        requestedCurrency: item.currency ?? null,
        requestedBasis: item.basis ?? null,
      });
      out.set(item.key, {
        ...outcome,
        entity: {
          entityId: entity.id,
          code: entity.entity_key,
          title: entity.title,
          kind: entity.entity_kind,
          sourceVersionId: entity.source_version_id,
        },
      });
    }
    return out;
  }

  /* ------------------------------------ Reusable Human Stock Checks ---- */

  async getStockSnapshot(
    ws: string,
    input: {
      entityId: string;
      projection: Projection;
      location?: string;
      basis?: 'available_to_sell' | 'physical_on_hand' | 'service_capacity';
      requestedQuantity?: string | null;
    },
  ): Promise<StockCheckCardView> {
    const location = (input.location ?? 'default').trim() || 'default';
    return this.database.withTenant(ws, async (tx) => {
      const entity = await one<{
        id: string;
        entity_key: string;
        title: string;
        entity_kind: string;
      }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, e.entity_kind
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws} AND e.id = ${input.entityId}
              AND e.status = 'active' AND s.deleted_at IS NULL
              ${input.projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}`,
      );
      if (!entity) {
        throw apiError(HttpStatus.NOT_FOUND, 'entity_not_found', 'Item not found in this workspace.');
      }

      const defaultBasis: 'available_to_sell' | 'service_capacity' =
        entity.entity_kind === 'service_offering' ? 'service_capacity' : 'available_to_sell';
      const requestedBasis = input.basis ?? defaultBasis;
      let actualBasis: 'available_to_sell' | 'physical_on_hand' | 'service_capacity' = requestedBasis;

      const proj = await one<{
        quantity: string;
        unit: string;
        source_kind: 'manual_staff' | 'erp_sync' | 'catalog_import';
        verified_by: string | null;
        verified_by_name: string | null;
        verified_at: string;
        observation_id: string;
        erp_authoritative_quantity: string | null;
        conflict_flagged: boolean;
        freshness_hours: number;
        revision: number;
      }>(
        tx,
        sql`SELECT p.quantity::text, p.unit, p.source_kind, p.verified_by,
                   u.display_name AS verified_by_name, p.verified_at, p.observation_id,
                   p.erp_authoritative_quantity::text, p.conflict_flagged, p.freshness_hours, p.revision
            FROM stock_current_projections p
            LEFT JOIN users u ON u.id = p.verified_by
            WHERE p.workspace_id = ${ws} AND p.entity_id = ${entity.id}
              AND p.location = ${location} AND p.basis = ${requestedBasis}`,
      );

      let availableQuantity: string | null = proj?.quantity ?? null;
      let unit = proj?.unit ?? (entity.entity_kind === 'service_offering' ? 'hours' : 'units');
      let sourceKind: StockCheckCardView['sourceKind'] = proj?.source_kind ?? 'unreported';
      let verifiedAt: string | null = proj?.verified_at ?? null;
      const freshnessHours = proj?.freshness_hours ?? 24;

      // Fallback to catalog commercial observation when no human/ERP projection exists yet.
      // CRITICAL (Section 2 & 4): Retain the ACTUAL observation kind (stock_physical -> physical_on_hand);
      // NEVER disguise physical on-hand stock as available_to_sell!
      if (availableQuantity === null) {
        const obsKinds =
          entity.entity_kind === 'service_offering'
            ? ['service_capacity']
            : ['stock_sellable', 'stock_physical'];
        const catObs = await one<{
          observation_kind: string;
          value_state: string;
          quantity: string | null;
          unit: string | null;
          location: string | null;
          reservations_deducted: boolean | null;
          observed_at: string;
        }>(
          tx,
          sql`SELECT observation_kind, value_state, quantity::text, unit, location, reservations_deducted, observed_at
              FROM knowledge_commercial_observations o
              WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id}
                AND o.is_current
                AND (o.location IS NULL OR o.location = ${location} OR ${location} = 'default')
                AND o.observation_kind IN (${sql.join(obsKinds.map((k) => sql`${k}`), sql`, `)})
                ${input.projection === 'buyer' ? sql`AND o.visibility <> 'internal_only'` : sql``}
              ORDER BY (o.location = ${location}) DESC, (o.observation_kind = 'stock_sellable') DESC, o.observed_at DESC
              LIMIT 1`,
        );
        if (catObs && (catObs.value_state === 'value' || catObs.value_state === 'zero')) {
          availableQuantity = catObs.value_state === 'zero' ? '0' : catObs.quantity;
          unit = catObs.unit ?? unit;
          sourceKind = 'catalog_import';
          verifiedAt = catObs.observed_at;
          if (catObs.observation_kind === 'stock_physical' || catObs.reservations_deducted === false) {
            actualBasis = 'physical_on_hand';
          } else if (catObs.observation_kind === 'service_capacity') {
            actualBasis = 'service_capacity';
          } else {
            actualBasis = 'available_to_sell';
          }
        }
      }

      const isStale = verifiedAt
        ? Date.now() - new Date(verifiedAt).getTime() > freshnessHours * 3_600_000
        : true;

      let shortfallQuantity: string | null = null;
      let shortfallOptions: string[] = [];
      if (availableQuantity !== null && input.requestedQuantity) {
        const availDec = new Decimal(availableQuantity);
        const reqDec = new Decimal(input.requestedQuantity);
        if (availDec.lessThan(reqDec)) {
          shortfallQuantity = reqDec.minus(availDec).toString();
          shortfallOptions =
            entity.entity_kind === 'service_offering'
              ? ['Adjust service duration', 'Check another team/resource', 'Schedule alternate slot', 'Defer']
              : [
                  `Quote ${availDec.toString()}`,
                  'Check another location',
                  'Explore alternatives',
                  `Discuss remaining ${shortfallQuantity}`,
                  'Defer',
                ];
        }
      }

      // Buyer-safe projection omits internal verifier identity
      return {
        entityId: entity.id,
        itemCode: entity.entity_key,
        itemTitle: entity.title,
        entityKind: entity.entity_kind,
        location,
        basis: actualBasis,
        unit,
        requestedQuantity: input.requestedQuantity ?? null,
        availableQuantity,
        sourceKind,
        verifiedBy: input.projection === 'internal' ? (proj?.verified_by ?? null) : null,
        verifiedByName: input.projection === 'internal' ? (proj?.verified_by_name ?? null) : null,
        verifiedAt,
        freshnessHours,
        isStale,
        erpConflictFlagged: Boolean(proj?.conflict_flagged),
        erpAuthoritativeQuantity: proj?.erp_authoritative_quantity ?? null,
        revision: proj?.revision ?? 0,
        observationId: proj?.observation_id ?? null,
        shortfallQuantity,
        shortfallOptions,
      };
    });
  }

  /**
   * Records a staff stock decision:
   *  - `skip`: records a local deferred decision WITHOUT mutating the stored observation or timestamp.
   *  - `continue`: validates non-negative decimal quantity (0 allowed), checks expectedRevision,
   *    enforces idempotency, writes append-only observation + updates current projection atomically,
   *    and flags conflicts instead of silently overwriting authoritative ERP stock.
   */
  async recordStockDecision(
    ws: string,
    actorUserId: string,
    input: StockDecisionInput,
    requestId?: string,
  ): Promise<{
    action: 'continue' | 'skip';
    deferred: boolean;
    observationId: string | null;
    snapshot: StockCheckCardView;
  }> {
    const location = input.location.trim() || 'default';

    // Skip preserves previous observation & timestamp completely!
    if (input.action === 'skip') {
      const snapshot = await this.getStockSnapshot(ws, {
        entityId: input.entityId,
        projection: 'internal',
        location,
        basis: input.basis,
        requestedQuantity: input.requestedQuantity !== undefined && input.requestedQuantity !== null ? String(input.requestedQuantity) : null,
      });

      await this.database.withTenant(
        ws,
        async (tx) => {
          if (input.threadId) {
            const decKey = `stock:${input.entityId}:${location}:${input.basis}`;
            await tx.execute(sql`
              INSERT INTO conversation_decisions (
                workspace_id, thread_id, requirement_id, decision_key, field_key, scope_key,
                status, value_json, provenance_json, created_by
              ) VALUES (
                ${ws}, ${input.threadId}, ${input.rfqLineId ?? 'stock'}, ${decKey}, 'availability', ${location},
                'skipped', ${jsonb({ skipped: true, previousQuantity: snapshot.availableQuantity, previousVerifiedAt: snapshot.verifiedAt })},
                ${jsonb({ actorUserId, idempotencyKey: input.idempotencyKey })}, ${actorUserId}
              )
              ON CONFLICT (workspace_id, thread_id, decision_key) DO UPDATE SET
                status = 'skipped',
                value_json = EXCLUDED.value_json,
                updated_at = now()`);
          }
          await audit(tx, {
            workspaceId: ws,
            userId: actorUserId,
            action: 'stock.verification.skipped',
            targetType: 'knowledge_entity',
            targetId: input.entityId,
            metadata: { location, basis: input.basis, preservedQuantity: snapshot.availableQuantity },
            requestId,
          });
        },
        { userId: actorUserId },
      );

      return { action: 'skip', deferred: true, observationId: snapshot.observationId, snapshot };
    }

    // Validate entered quantity strictly (0 is valid; negative, NaN, empty, ambiguous rejected)
    if (input.quantity === null || input.quantity === undefined || String(input.quantity).trim() === '') {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_stock_quantity', 'Enter a valid non-negative quantity before clicking Continue.');
    }
    const rawQtyStr = String(input.quantity).trim();
    if (!/^\d+(?:\.\d{1,4})?$/.test(rawQtyStr)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'invalid_stock_quantity',
        'Stock quantity must be a clean non-negative number (zero is allowed; negative or ambiguous text is rejected).',
      );
    }
    const qtyDec = new Decimal(rawQtyStr);
    if (!qtyDec.isFinite() || qtyDec.isNegative()) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_stock_quantity', 'Stock quantity cannot be negative.');
    }

    const reqQtyStr =
      input.requestedQuantity !== null && input.requestedQuantity !== undefined && String(input.requestedQuantity).trim() !== ''
        ? String(input.requestedQuantity).trim()
        : null;

    const committed = await this.database.withTenant(
      ws,
      async (tx) => {
        // 1) Idempotency check
        const existingObs = await one<{ id: string; quantity: string }>(
          tx,
          sql`SELECT id, quantity::text FROM stock_verification_observations
              WHERE workspace_id = ${ws} AND idempotency_key = ${input.idempotencyKey}`,
        );
        if (existingObs) {
          if (!new Decimal(existingObs.quantity).equals(qtyDec)) {
            throw apiError(
              HttpStatus.CONFLICT,
              'idempotency_key_reused',
              'This stock verification key was already used with a different quantity.',
            );
          }
          return { observationId: existingObs.id, replayed: true };
        }

        // 2) Verify entity exists in this workspace
        const entity = await one<{ id: string; entity_key: string }>(
          tx,
          sql`SELECT e.id, e.entity_key
              FROM knowledge_entities e
              JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
              WHERE e.workspace_id = ${ws} AND e.id = ${input.entityId} AND e.status = 'active' AND s.deleted_at IS NULL`,
        );
        if (!entity) {
          throw apiError(HttpStatus.NOT_FOUND, 'entity_not_found', 'Item not found in this workspace.');
        }

        // 3) Lock current projection row for optimistic concurrency & ERP reconciliation
        const currentProj = await one<{
          quantity: string;
          source_kind: string;
          erp_authoritative_quantity: string | null;
          revision: number;
        }>(
          tx,
          sql`SELECT quantity::text, source_kind, erp_authoritative_quantity::text, revision
              FROM stock_current_projections
              WHERE workspace_id = ${ws} AND entity_id = ${entity.id}
                AND location = ${location} AND basis = ${input.basis}
              FOR UPDATE`,
        );

        const currentRev = currentProj?.revision ?? 0;
        if (input.expectedRevision !== undefined && input.expectedRevision !== currentRev) {
          throw apiError(
            HttpStatus.CONFLICT,
            'stock_revision_conflict',
            `Stock record was updated by another user (expected revision ${input.expectedRevision}, current revision ${currentRev}). Reload before saving.`,
            { expectedRevision: input.expectedRevision, currentRevision: currentRev, currentQuantity: currentProj?.quantity ?? null },
          );
        }

        const obsId = randomUUID();
        const prevQty = currentProj?.quantity ?? null;
        await tx.execute(sql`
          INSERT INTO stock_verification_observations (
            id, workspace_id, entity_id, variant_code, location, basis, unit,
            quantity, previous_quantity, requested_quantity, source_kind,
            actor_user_id, thread_id, rfq_line_id, freshness_hours, idempotency_key, notes, verified_at
          ) VALUES (
            ${obsId}, ${ws}, ${entity.id}, ${entity.entity_key}, ${location}, ${input.basis}, ${input.unit},
            ${qtyDec.toString()}::numeric, ${prevQty}::numeric, ${reqQtyStr}::numeric, 'manual_staff',
            ${actorUserId}, ${input.threadId ?? null}, ${input.rfqLineId ?? null}, 24,
            ${input.idempotencyKey}, ${input.notes ?? null}, now()
          )`);

        // Never silently overwrite authoritative ERP stock: flag conflict while recording manual verification
        const hasErp = currentProj?.erp_authoritative_quantity !== null && currentProj?.erp_authoritative_quantity !== undefined;
        const erpConflict = hasErp && !new Decimal(currentProj!.erp_authoritative_quantity!).equals(qtyDec);

        await tx.execute(sql`
          INSERT INTO stock_current_projections (
            workspace_id, entity_id, location, basis, unit, quantity, source_kind,
            verified_by, verified_at, observation_id, conflict_flagged, freshness_hours, revision, updated_at
          ) VALUES (
            ${ws}, ${entity.id}, ${location}, ${input.basis}, ${input.unit}, ${qtyDec.toString()}::numeric, 'manual_staff',
            ${actorUserId}, now(), ${obsId}, ${erpConflict}, 24, 1, now()
          )
          ON CONFLICT (workspace_id, entity_id, location, basis) DO UPDATE SET
            unit = EXCLUDED.unit,
            quantity = EXCLUDED.quantity,
            source_kind = CASE WHEN stock_current_projections.erp_authoritative_quantity IS NOT NULL THEN stock_current_projections.source_kind ELSE 'manual_staff' END,
            verified_by = EXCLUDED.verified_by,
            verified_at = now(),
            observation_id = EXCLUDED.observation_id,
            conflict_flagged = ${erpConflict},
            revision = stock_current_projections.revision + 1,
            updated_at = now()`);

        if (input.threadId) {
          const decKey = `stock:${entity.id}:${location}:${input.basis}`;
          await tx.execute(sql`
            INSERT INTO conversation_decisions (
              workspace_id, thread_id, requirement_id, decision_key, field_key, scope_key,
              status, value_json, previous_value_json, provenance_json, created_by
            ) VALUES (
              ${ws}, ${input.threadId}, ${input.rfqLineId ?? 'stock'}, ${decKey}, 'availability', ${location},
              'answered', ${jsonb({ quantity: qtyDec.toString(), unit: input.unit, observationId: obsId })},
              ${prevQty !== null ? jsonb({ quantity: prevQty }) : sql`NULL`},
              ${jsonb({ actorUserId, source: 'manual_staff', idempotencyKey: input.idempotencyKey })}, ${actorUserId}
            )
            ON CONFLICT (workspace_id, thread_id, decision_key) DO UPDATE SET
              status = 'answered',
              previous_value_json = conversation_decisions.value_json,
              value_json = EXCLUDED.value_json,
              provenance_json = EXCLUDED.provenance_json,
              updated_at = now()`);
        }

        await audit(tx, {
          workspaceId: ws,
          userId: actorUserId,
          action: 'stock.verification.recorded',
          targetType: 'stock_verification_observation',
          targetId: obsId,
          metadata: { entityId: entity.id, location, basis: input.basis, quantity: qtyDec.toString(), prevQty, erpConflict },
          requestId,
        });

        return { observationId: obsId, replayed: false };
      },
      { userId: actorUserId },
    );

    const snapshot = await this.getStockSnapshot(ws, {
      entityId: input.entityId,
      projection: 'internal',
      location,
      basis: input.basis,
      requestedQuantity: reqQtyStr,
    });
    return { action: 'continue', deferred: false, observationId: committed.observationId, snapshot };
  }

  /** Records an authoritative ERP stock value (used by ERP sync adapters and conflict tests). */
  async recordAuthoritativeErpStock(
    ws: string,
    input: {
      entityId: string;
      location: string;
      basis?: 'available_to_sell' | 'physical_on_hand' | 'service_capacity';
      quantity: string;
      unit?: string;
    },
  ) {
    const basis = input.basis ?? 'available_to_sell';
    const unit = input.unit ?? 'units';
    const qtyDec = new Decimal(input.quantity);
    const obsId = randomUUID();
    await this.database.withTenant(ws, async (tx) => {
      await tx.execute(sql`
        INSERT INTO stock_verification_observations (
          id, workspace_id, entity_id, variant_code, location, basis, unit,
          quantity, source_kind, idempotency_key, verified_at
        ) VALUES (
          ${obsId}, ${ws}, ${input.entityId}, '', ${input.location}, ${basis}, ${unit},
          ${qtyDec.toString()}::numeric, 'erp_sync', ${`erp:${obsId}`}, now()
        )`);
      await tx.execute(sql`
        INSERT INTO stock_current_projections (
          workspace_id, entity_id, location, basis, unit, quantity, source_kind,
          verified_at, observation_id, erp_authoritative_quantity, erp_observed_at,
          conflict_flagged, revision, updated_at
        ) VALUES (
          ${ws}, ${input.entityId}, ${input.location}, ${basis}, ${unit}, ${qtyDec.toString()}::numeric, 'erp_sync',
          now(), ${obsId}, ${qtyDec.toString()}::numeric, now(), false, 1, now()
        )
        ON CONFLICT (workspace_id, entity_id, location, basis) DO UPDATE SET
          erp_authoritative_quantity = EXCLUDED.erp_authoritative_quantity,
          erp_observed_at = now(),
          conflict_flagged = (stock_current_projections.quantity <> EXCLUDED.erp_authoritative_quantity),
          revision = stock_current_projections.revision + 1,
          updated_at = now()`);
    });
    return { observationId: obsId };
  }

  /* ------------------------------ Persisted Workspace Tax Settings ----- */

  async getTaxSettings(ws: string): Promise<WorkspaceTaxSettingsView> {
    const useCache = !process.env.VITEST && process.env.NODE_ENV !== 'test';
    if (useCache) {
      const hit = this.taxSettingsCache.get(ws);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }
    const result = await this.database.withTenant(ws, async (tx) => {
      const row = await one<{
        configured: boolean;
        tax_mode: string;
        default_rate: string | null;
        tax_label: string;
        tax_inclusive: boolean;
        default_currency: string | null;
        approval_threshold_amount: string | null;
        require_manager_approval: boolean;
        enforce_separation_of_duties: boolean;
        revision: number;
        updated_at: string;
      }>(
        tx,
        sql`SELECT configured, tax_mode, default_rate::text, tax_label, tax_inclusive, default_currency,
                   approval_threshold_amount::text, require_manager_approval, enforce_separation_of_duties,
                   revision, updated_at
            FROM workspace_tax_settings WHERE workspace_id = ${ws}`,
      );
      if (!row) {
        return {
          workspaceId: ws,
          configured: false,
          taxMode: 'unconfigured',
          defaultRate: null,
          taxLabel: 'Tax unconfirmed',
          taxInclusive: false,
          defaultCurrency: null,
          approvalThresholdAmount: null,
          requireManagerApproval: false,
          enforceSeparationOfDuties: true,
          revision: 0,
          updatedAt: null,
        };
      }
      return {
        workspaceId: ws,
        configured: row.configured,
        taxMode: row.tax_mode,
        defaultRate: row.default_rate,
        taxLabel: row.tax_label,
        taxInclusive: row.tax_inclusive,
        defaultCurrency: row.default_currency,
        approvalThresholdAmount: row.approval_threshold_amount,
        requireManagerApproval: row.require_manager_approval,
        enforceSeparationOfDuties: row.enforce_separation_of_duties,
        revision: row.revision,
        updatedAt: row.updated_at,
      };
    });
    if (useCache) {
      if (this.taxSettingsCache.size > 500) this.taxSettingsCache.clear();
      this.taxSettingsCache.set(ws, { expiresAt: Date.now() + CommercialPricingService.TAX_CACHE_TTL_MS, value: result });
    }
    return result;
  }

  async updateTaxSettings(
    ws: string,
    actorUserId: string,
    input: WorkspaceTaxSettingsInput,
    requestId?: string,
  ): Promise<WorkspaceTaxSettingsView> {
    const rateVal =
      input.defaultRate === null || input.defaultRate === undefined || String(input.defaultRate).trim() === ''
        ? null
        : new Decimal(String(input.defaultRate)).toString();
    const thresholdVal =
      input.approvalThresholdAmount === null ||
      input.approvalThresholdAmount === undefined ||
      String(input.approvalThresholdAmount).trim() === ''
        ? null
        : new Decimal(String(input.approvalThresholdAmount)).toString();
    const configured = input.configured ?? (rateVal !== null);

    return this.database.withTenant(
      ws,
      async (tx) => {
        const existing = await one<{ revision: number }>(
          tx,
          sql`SELECT revision FROM workspace_tax_settings WHERE workspace_id = ${ws} FOR UPDATE`,
        );
        const curRev = existing?.revision ?? 0;
        if (input.expectedRevision !== undefined && input.expectedRevision !== curRev) {
          throw apiError(
            HttpStatus.CONFLICT,
            'tax_settings_revision_conflict',
            `Tax settings changed concurrently (expected revision ${input.expectedRevision}, current ${curRev}).`,
          );
        }

        const saved = await one<{
          configured: boolean;
          tax_mode: string;
          default_rate: string | null;
          tax_label: string;
          tax_inclusive: boolean;
          default_currency: string | null;
          approval_threshold_amount: string | null;
          require_manager_approval: boolean;
          enforce_separation_of_duties: boolean;
          revision: number;
          updated_at: string;
        }>(
          tx,
          sql`INSERT INTO workspace_tax_settings (
                workspace_id, configured, tax_mode, default_rate, tax_label, tax_inclusive,
                default_currency, approval_threshold_amount, require_manager_approval,
                enforce_separation_of_duties, updated_by, revision, updated_at
              ) VALUES (
                ${ws}, ${configured}, ${input.taxMode}, ${rateVal}::numeric, ${input.taxLabel},
                ${input.taxInclusive}, ${input.defaultCurrency ?? null}, ${thresholdVal}::numeric,
                ${input.requireManagerApproval}, ${input.enforceSeparationOfDuties}, ${actorUserId}, 1, now()
              )
              ON CONFLICT (workspace_id) DO UPDATE SET
                configured = EXCLUDED.configured,
                tax_mode = EXCLUDED.tax_mode,
                default_rate = EXCLUDED.default_rate,
                tax_label = EXCLUDED.tax_label,
                tax_inclusive = EXCLUDED.tax_inclusive,
                default_currency = EXCLUDED.default_currency,
                approval_threshold_amount = EXCLUDED.approval_threshold_amount,
                require_manager_approval = EXCLUDED.require_manager_approval,
                enforce_separation_of_duties = EXCLUDED.enforce_separation_of_duties,
                updated_by = EXCLUDED.updated_by,
                revision = workspace_tax_settings.revision + 1,
                updated_at = now()
              RETURNING configured, tax_mode, default_rate::text, tax_label, tax_inclusive, default_currency,
                        approval_threshold_amount::text, require_manager_approval, enforce_separation_of_duties,
                        revision, updated_at`,
        );

        await audit(tx, {
          workspaceId: ws,
          userId: actorUserId,
          action: 'workspace.tax_settings.updated',
          targetType: 'workspace_tax_settings',
          targetId: ws,
          metadata: { taxMode: input.taxMode, defaultRate: rateVal, requireManagerApproval: input.requireManagerApproval },
          requestId,
        });

        const updatedView: WorkspaceTaxSettingsView = {
          workspaceId: ws,
          configured: saved!.configured,
          taxMode: saved!.tax_mode,
          defaultRate: saved!.default_rate,
          taxLabel: saved!.tax_label,
          taxInclusive: saved!.tax_inclusive,
          defaultCurrency: saved!.default_currency,
          approvalThresholdAmount: saved!.approval_threshold_amount,
          requireManagerApproval: saved!.require_manager_approval,
          enforceSeparationOfDuties: saved!.enforce_separation_of_duties,
          revision: saved!.revision,
          updatedAt: saved!.updated_at,
        };
        this.taxSettingsCache.delete(ws);
        return updatedView;
      },
      { userId: actorUserId },
    );
  }

  /**
   * Single set-based scoped bulk read for active workflow/review stock checks (Section 4).
   * Runs inside ONE tenant transaction instead of N per-item transactions (10x faster on multi-line quotes).
   */
  async getStockSnapshotsBulk(
    ws: string,
    input: {
      projection: Projection;
      items: Array<{
        entityId: string;
        location?: string;
        basis?: 'available_to_sell' | 'physical_on_hand' | 'service_capacity';
        requestedQuantity?: string | number | null;
      }>;
    },
  ): Promise<StockCheckCardView[]> {
    if (!input.items.length) return [];

    // Deduplicate by (entityId, location, basis) while preserving caller order and summing shared demand
    const demandByPool = new Map<string, Decimal>();
    for (const item of input.items) {
      const loc = (item.location ?? 'default').trim() || 'default';
      const key = `${item.entityId}|${loc}|${item.basis ?? 'auto'}`;
      if (item.requestedQuantity !== null && item.requestedQuantity !== undefined && String(item.requestedQuantity).trim() !== '') {
        try {
          const prev = demandByPool.get(key) ?? new Decimal(0);
          demandByPool.set(key, prev.plus(new Decimal(String(item.requestedQuantity).trim())));
        } catch {
          // ignore malformed numeric hint
        }
      }
    }

    const seen = new Set<string>();
    const uniqueItems = input.items.filter((it) => {
      const loc = (it.location ?? 'default').trim() || 'default';
      const key = `${it.entityId}|${loc}|${it.basis ?? 'auto'}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const uniqueEntityIds = [...new Set(uniqueItems.map((it) => it.entityId))];

    const { entityMap, projMap, obsByEntity } = await this.database.withTenant(ws, async (tx) => {
      const entities = await q<{
        id: string;
        entity_key: string;
        title: string;
        entity_kind: string;
      }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, e.entity_kind
            FROM knowledge_entities e
            JOIN knowledge_sources s ON s.workspace_id = e.workspace_id AND s.id = e.owner_source_id
            WHERE e.workspace_id = ${ws} AND e.id = ANY(${uuidArray(uniqueEntityIds)})
              AND e.status = 'active' AND s.deleted_at IS NULL
              ${input.projection === 'buyer' ? sql`AND e.visibility <> 'internal_only'` : sql``}`,
      );
      const eMap = new Map(entities.map((e) => [e.id, e]));
      const liveIds = entities.map((e) => e.id);
      if (liveIds.length === 0) {
        return {
          entityMap: eMap,
          projMap: new Map<string, {
            entity_id: string;
            location: string;
            basis: string;
            quantity: string;
            unit: string;
            source_kind: 'manual_staff' | 'erp_sync' | 'catalog_import';
            verified_by: string | null;
            verified_by_name: string | null;
            verified_at: string;
            observation_id: string;
            erp_authoritative_quantity: string | null;
            conflict_flagged: boolean;
            freshness_hours: number;
            revision: number;
          }>(),
          obsByEntity: new Map<string, Array<{
            entity_id: string;
            observation_kind: string;
            value_state: string;
            quantity: string | null;
            unit: string | null;
            location: string | null;
            reservations_deducted: boolean | null;
            observed_at: string;
          }>>(),
        };
      }

      const [projRows, obsRows] = await Promise.all([
        q<{
          entity_id: string;
          location: string;
          basis: string;
          quantity: string;
          unit: string;
          source_kind: 'manual_staff' | 'erp_sync' | 'catalog_import';
          verified_by: string | null;
          verified_by_name: string | null;
          verified_at: string;
          observation_id: string;
          erp_authoritative_quantity: string | null;
          conflict_flagged: boolean;
          freshness_hours: number;
          revision: number;
        }>(
          tx,
          sql`SELECT p.entity_id, p.location, p.basis, p.quantity::text, p.unit, p.source_kind, p.verified_by,
                     u.display_name AS verified_by_name, p.verified_at, p.observation_id,
                     p.erp_authoritative_quantity::text, p.conflict_flagged, p.freshness_hours, p.revision
              FROM stock_current_projections p
              LEFT JOIN users u ON u.id = p.verified_by
              WHERE p.workspace_id = ${ws} AND p.entity_id = ANY(${uuidArray(liveIds)})`,
        ),
        q<{
          entity_id: string;
          observation_kind: string;
          value_state: string;
          quantity: string | null;
          unit: string | null;
          location: string | null;
          reservations_deducted: boolean | null;
          observed_at: string;
        }>(
          tx,
          sql`SELECT entity_id, observation_kind, value_state, quantity::text, unit, location,
                     reservations_deducted, observed_at
              FROM knowledge_commercial_observations o
              WHERE o.workspace_id = ${ws} AND o.entity_id = ANY(${uuidArray(liveIds)})
                AND o.is_current
                AND o.observation_kind IN ('stock_sellable', 'stock_physical', 'service_capacity')
                ${input.projection === 'buyer' ? sql`AND o.visibility <> 'internal_only'` : sql``}
              ORDER BY (o.observation_kind = 'stock_sellable') DESC, o.observed_at DESC`,
        ),
      ]);

      const pMap = new Map<string, (typeof projRows)[number]>();
      for (const p of projRows) {
        pMap.set(`${p.entity_id}|${p.location}|${p.basis}`, p);
      }
      const oMap = new Map<string, (typeof obsRows)>();
      for (const o of obsRows) {
        const list = oMap.get(o.entity_id) ?? [];
        list.push(o);
        oMap.set(o.entity_id, list);
      }
      return { entityMap: eMap, projMap: pMap, obsByEntity: oMap };
    });

    const nowMs = Date.now();
    const results: StockCheckCardView[] = [];
    for (const item of uniqueItems) {
      const entity = entityMap.get(item.entityId);
      if (!entity) continue;
      const loc = (item.location ?? 'default').trim() || 'default';
      const defaultBasis: 'available_to_sell' | 'service_capacity' =
        entity.entity_kind === 'service_offering' ? 'service_capacity' : 'available_to_sell';
      const requestedBasis = item.basis ?? defaultBasis;
      let actualBasis: 'available_to_sell' | 'physical_on_hand' | 'service_capacity' = requestedBasis;

      const proj = projMap.get(`${entity.id}|${loc}|${requestedBasis}`) ?? null;
      let availableQuantity: string | null = proj?.quantity ?? null;
      let unit = proj?.unit ?? (entity.entity_kind === 'service_offering' ? 'hours' : 'units');
      let sourceKind: StockCheckCardView['sourceKind'] = proj?.source_kind ?? 'unreported';
      let verifiedAt: string | null = proj?.verified_at ?? null;
      const freshnessHours = proj?.freshness_hours ?? 24;

      if (availableQuantity === null) {
        const allowedKinds =
          entity.entity_kind === 'service_offering'
            ? new Set(['service_capacity'])
            : new Set(['stock_sellable', 'stock_physical']);
        const candidates = (obsByEntity.get(entity.id) ?? []).filter(
          (o) => allowedKinds.has(o.observation_kind) && (o.location === null || o.location === loc || loc === 'default'),
        );
        // Prefer exact location match, then stock_sellable, then newest observed_at
        candidates.sort((a, b) => {
          const locDiff = Number(b.location === loc) - Number(a.location === loc);
          if (locDiff !== 0) return locDiff;
          const kindDiff = Number(b.observation_kind === 'stock_sellable') - Number(a.observation_kind === 'stock_sellable');
          if (kindDiff !== 0) return kindDiff;
          return Date.parse(b.observed_at) - Date.parse(a.observed_at);
        });
        const catObs = candidates[0] ?? null;
        if (catObs && (catObs.value_state === 'value' || catObs.value_state === 'zero')) {
          availableQuantity = catObs.value_state === 'zero' ? '0' : catObs.quantity;
          unit = catObs.unit ?? unit;
          sourceKind = 'catalog_import';
          verifiedAt = catObs.observed_at;
          if (catObs.observation_kind === 'stock_physical' || catObs.reservations_deducted === false) {
            actualBasis = 'physical_on_hand';
          } else if (catObs.observation_kind === 'service_capacity') {
            actualBasis = 'service_capacity';
          } else {
            actualBasis = 'available_to_sell';
          }
        }
      }

      const isStale = verifiedAt ? nowMs - new Date(verifiedAt).getTime() > freshnessHours * 3_600_000 : true;
      const poolKey = `${item.entityId}|${loc}|${item.basis ?? 'auto'}`;
      const requestedQuantity =
        demandByPool.get(poolKey)?.toString() ??
        (item.requestedQuantity != null ? String(item.requestedQuantity) : null);

      let shortfallQuantity: string | null = null;
      let shortfallOptions: string[] = [];
      if (availableQuantity !== null && requestedQuantity) {
        const availDec = new Decimal(availableQuantity);
        const reqDec = new Decimal(requestedQuantity);
        if (availDec.lessThan(reqDec)) {
          shortfallQuantity = reqDec.minus(availDec).toString();
          shortfallOptions =
            entity.entity_kind === 'service_offering'
              ? ['Adjust service duration', 'Check another team/resource', 'Schedule alternate slot', 'Defer']
              : [
                  `Quote ${availDec.toString()}`,
                  'Check another location',
                  'Explore alternatives',
                  `Discuss remaining ${shortfallQuantity}`,
                  'Defer',
                ];
        }
      }

      results.push({
        entityId: entity.id,
        itemCode: entity.entity_key,
        itemTitle: entity.title,
        entityKind: entity.entity_kind,
        location: loc,
        basis: actualBasis,
        unit,
        requestedQuantity,
        availableQuantity,
        sourceKind,
        verifiedBy: input.projection === 'internal' ? (proj?.verified_by ?? null) : null,
        verifiedByName: input.projection === 'internal' ? (proj?.verified_by_name ?? null) : null,
        verifiedAt,
        freshnessHours,
        isStale,
        erpConflictFlagged: Boolean(proj?.conflict_flagged),
        erpAuthoritativeQuantity: proj?.erp_authoritative_quantity ?? null,
        revision: proj?.revision ?? 0,
        observationId: proj?.observation_id ?? null,
        shortfallQuantity,
        shortfallOptions,
      });
    }
    return results;
  }

  /**
   * Batch stock decision handler (explicit staff edits or skips with atomic audit).
   * Requires `stock.verify` at the controller boundary.
   */
  async recordStockDecisionsBatch(
    ws: string,
    actorUserId: string,
    decisions: StockDecisionInput[],
    requestId?: string,
  ): Promise<
    Array<{
      entityId: string;
      action: 'continue' | 'skip';
      deferred: boolean;
      observationId: string | null;
      snapshot: StockCheckCardView;
    }>
  > {
    const out: Array<{
      entityId: string;
      action: 'continue' | 'skip';
      deferred: boolean;
      observationId: string | null;
      snapshot: StockCheckCardView;
    }> = [];
    for (const d of decisions) {
      const res = await this.recordStockDecision(ws, actorUserId, d, requestId);
      out.push({ entityId: d.entityId, ...res });
    }
    return out;
  }
}
