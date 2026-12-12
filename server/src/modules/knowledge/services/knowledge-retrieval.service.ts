/**
 * Retrieval readiness: the typed, workspace-scoped queries future chat /
 * RFQ / quoting consumers will call. Every query:
 *  - filters by workspace_id first (tenant isolation does not depend on RLS),
 *  - reads only ACTIVE entities of LIVE sources,
 *  - for the buyer projection, never returns internal-only sources or facts,
 *  - reads prices and stock from typed observations, never from embeddings,
 *  - compares vectors only within the configured embedding model.
 * Exact (sequential) vector scan is used on purpose: no ANN index until a
 * measured, tenant-filtered recall check justifies one.
 */
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { AiService } from '../../../infrastructure/ai/ai.service.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { type BillingBasis, type Currency, normalizeText, parseDuration } from '../domain/values.js';
import { queryVariants } from '../domain/transliterate.js';
import { one, q, type Tx, uuidArray } from '../knowledge.db.js';

export type Projection = 'buyer' | 'internal';

const STALE_PRICE_DAYS = 90;
/** Trigram matching runs for at most this many unmatched RFQ lines per call. */
const BULK_FUZZY_CAP = 500;

/** Entity is live and visible to the projection. */
const liveEntity = (alias: string, projection: Projection): SQL =>
  sql.raw(
    `${alias}.status = 'active' AND EXISTS (SELECT 1 FROM knowledge_sources ls WHERE ls.workspace_id = ${alias}.workspace_id AND ls.id = ${alias}.owner_source_id AND ls.deleted_at IS NULL AND ls.active_version_id IS NOT NULL)` +
      (projection === 'buyer' ? ` AND ${alias}.visibility <> 'internal_only'` : ''),
  );

const obsVisible = (alias: string, projection: Projection): SQL =>
  sql.raw(projection === 'buyer' ? `${alias}.visibility <> 'internal_only'` : 'true');

export interface Cursor {
  amount?: string;
  key: string;
  id: string;
}

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decodeCursor = (s?: string | null): Cursor | null => {
  if (!s) return null;
  try {
    return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Cursor;
  } catch {
    return null;
  }
};

/** Duration measures for "how long can it fly without stopping". */
const AIRBORNE_KEY = /(flight|flying|endurance|airborne|air[_ ]?time|hover|udan|udne)/i;
const OTHER_MEASURE_KEY = /(controller|remote|transmitter|charging|charge[_ ]?time|standby|battery[_ ]?life[_ ]?of[_ ]?controller)/i;
const NOT_CONTINUOUS = /(swap|total|combined|with (spare|extra) batter|multiple batter|cumulative)/i;

@Injectable()
export class KnowledgeRetrievalService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  private run<T>(ws: string, fn: (tx: Tx) => Promise<T>) {
    return this.database.withTenant(ws, fn);
  }

  /* -------- “₹2,000 se ₹5,000 ke beech kaun si services hain?” ---------- */

  async servicesByRate(
    ws: string,
    input: { min: string; max: string; currency: Currency; basis?: BillingBasis | null; projection: Projection; asOf?: string; cursor?: string | null; limit?: number },
  ) {
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const asOf = input.asOf ?? new Date().toISOString();
    const cursor = decodeCursor(input.cursor);
    return this.run(ws, async (tx) => {
      const base = sql`
        FROM knowledge_entities e
        JOIN knowledge_commercial_observations o ON o.workspace_id = e.workspace_id AND o.entity_id = e.id
        WHERE e.workspace_id = ${ws} AND e.entity_kind = 'service_offering' AND ${liveEntity('e', input.projection)}
          AND o.observation_kind = 'price' AND o.is_current AND o.value_state IN ('value','zero') AND ${obsVisible('o', input.projection)}
          AND o.currency = ${input.currency}
          AND o.amount BETWEEN ${input.min}::numeric AND ${input.max}::numeric
          AND (o.valid_from IS NULL OR o.valid_from <= ${asOf}::timestamptz)
          AND (o.valid_to IS NULL OR o.valid_to >= ${asOf}::timestamptz)
          ${input.basis ? sql`AND o.basis = ${input.basis}` : sql``}`;
      // Counts are computed over the FULL eligible set, per billing basis: per-hour and
      // per-project rates are never merged into one number.
      const counts = await q<{ basis: string | null; n: number; min: string; max: string }>(
        tx,
        sql`SELECT o.basis, count(*)::int AS n, min(o.amount)::text AS min, max(o.amount)::text AS max ${base} GROUP BY o.basis ORDER BY o.basis`,
      );
      const items = await q<{ id: string; entity_key: string; title: string; amount: string; currency: string; basis: string | null; observed_at: string; evidence_id: string }>(
        tx,
        sql`SELECT e.id, e.entity_key, e.title, o.amount::text, o.currency, o.basis, o.observed_at, o.evidence_id ${base}
            ${cursor ? sql`AND (o.amount, e.entity_key, e.id) > (${cursor.amount}::numeric, ${cursor.key}, ${cursor.id}::uuid)` : sql``}
            ORDER BY o.amount, e.entity_key, e.id LIMIT ${limit + 1}`,
      );
      const page = items.slice(0, limit);
      const last = page.at(-1);
      return {
        total: counts.reduce((n, c) => n + c.n, 0),
        byBasis: counts.map((c) => ({ basis: c.basis ?? 'unstated', count: c.n, minAmount: c.min, maxAmount: c.max })),
        items: page.map((i) => ({ entityId: i.id, code: i.entity_key, title: i.title, amount: i.amount, currency: i.currency, basis: i.basis, observedAt: i.observed_at, evidenceId: i.evidence_id })),
        nextCursor: items.length > limit && last ? encodeCursor({ amount: last.amount, key: last.entity_key, id: last.id }) : null,
      };
    });
  }

  /* -------------------------- entity resolution (code / alias) ---------- */

  async resolve(ws: string, query: string, projection: Projection, kinds: string[] = ['product_variant', 'service_offering', 'product_family', 'offer']) {
    const norm = normalizeText(query);
    return this.run(ws, async (tx) => {
      const kindList = sql.join(kinds.map((k) => sql`${k}`), sql`, `);
      const exact = await q<{ id: string; entity_kind: string; entity_key: string; title: string; via: string }>(
        tx,
        sql`SELECT DISTINCT e.id, e.entity_kind, e.entity_key, e.title, 'exact' AS via
            FROM knowledge_entities e
            LEFT JOIN knowledge_aliases a ON a.workspace_id = e.workspace_id AND a.entity_id = e.id
            WHERE e.workspace_id = ${ws} AND e.entity_kind IN (${kindList}) AND ${liveEntity('e', projection)}
              AND (lower(e.entity_key) = ${query.trim().toLowerCase()} OR a.alias_norm = ${norm})
            LIMIT 20`,
      );
      if (exact.length) return exact;
      return q<{ id: string; entity_kind: string; entity_key: string; title: string; via: string; score: number }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title, 'similar' AS via, max(similarity(a.alias_norm, ${norm}))::float AS score
            FROM knowledge_entities e
            JOIN knowledge_aliases a ON a.workspace_id = e.workspace_id AND a.entity_id = e.id
            WHERE e.workspace_id = ${ws} AND e.entity_kind IN (${kindList}) AND ${liveEntity('e', projection)}
              AND a.alias_norm % ${norm}
            GROUP BY e.id, e.entity_kind, e.entity_key, e.title
            ORDER BY score DESC LIMIT 10`,
      );
    });
  }

  /* ------------- RFQ with 1,000+ lines: set-based, no per-item embeddings -- */

  /**
   * Resolves many RFQ lines at once. Three set-based queries regardless of the
   * line count: exact code/alias match, trigram match for what is left (capped),
   * then current price and stock for every matched item. Everything is filtered
   * by workspace first; the buyer projection never sees internal-only data.
   */
  async bulkLookup(ws: string, input: { items: Array<{ ref?: string; query: string; quantity?: string }>; projection: Projection }) {
    const projection = input.projection;
    const kinds = sql`'product_variant', 'service_offering', 'offer'`;
    const req = input.items.map((it, i) => ({ i, code: it.query.trim(), norm: normalizeText(it.query).slice(0, 300), qty: it.quantity ?? null }));
    return this.run(ws, async (tx) => {
      const reqJson = JSON.stringify(req.map(({ i, code, norm }) => ({ i, code, norm })));
      const exact = await q<{ i: number; id: string; entity_key: string; title: string; entity_kind: string }>(
        tx,
        sql`WITH r AS (SELECT * FROM jsonb_to_recordset(${reqJson}::jsonb) AS x(i int, code text, norm text)),
            hits AS (
              SELECT r.i, e.id FROM r JOIN knowledge_entities e ON e.workspace_id = ${ws} AND e.entity_key = r.code AND e.entity_kind IN (${kinds})
              UNION
              SELECT r.i, a.entity_id FROM r JOIN knowledge_aliases a ON a.workspace_id = ${ws} AND a.alias_norm = r.norm
            )
            SELECT h.i, e.id, e.entity_key, e.title, e.entity_kind FROM hits h
            JOIN knowledge_entities e ON e.workspace_id = ${ws} AND e.id = h.id
            WHERE e.entity_kind IN (${kinds}) AND ${liveEntity('e', projection)}
            ORDER BY h.i, e.entity_key`,
      );
      const byItem = new Map<number, Array<{ id: string; entity_key: string; title: string; score: number; via: 'exact' | 'similar' }>>();
      for (const h of exact) {
        const list = byItem.get(h.i) ?? [];
        if (list.length < 5) list.push({ id: h.id, entity_key: h.entity_key, title: h.title, score: 1, via: 'exact' });
        byItem.set(h.i, list);
      }
      const left = req.filter((r) => !byItem.has(r.i) && r.norm.length >= 3).slice(0, BULK_FUZZY_CAP);
      if (left.length) {
        const fuzzy = await q<{ i: number; id: string; entity_key: string; title: string; score: number }>(
          tx,
          sql`WITH r AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(left.map(({ i, norm }) => ({ i, norm })))}::jsonb) AS x(i int, norm text))
              SELECT r.i, m.id, m.entity_key, m.title, m.score FROM r
              CROSS JOIN LATERAL (
                SELECT e.id, e.entity_key, e.title, max(similarity(a.alias_norm, r.norm))::float AS score
                FROM knowledge_aliases a
                JOIN knowledge_entities e ON e.workspace_id = a.workspace_id AND e.id = a.entity_id
                WHERE a.workspace_id = ${ws} AND a.alias_norm % r.norm AND e.entity_kind IN (${kinds}) AND ${liveEntity('e', projection)}
                GROUP BY e.id, e.entity_key, e.title ORDER BY score DESC LIMIT 3
              ) m`,
        );
        for (const h of fuzzy) {
          const list = byItem.get(h.i) ?? [];
          list.push({ id: h.id, entity_key: h.entity_key, title: h.title, score: h.score, via: 'similar' });
          byItem.set(h.i, list);
        }
      }

      const chosen = new Map<number, { id: string; entity_key: string; title: string; via: string; score: number }>();
      for (const [i, list] of byItem) {
        const exactOnes = list.filter((c) => c.via === 'exact');
        if (exactOnes.length === 1) chosen.set(i, exactOnes[0]);
        else if (!exactOnes.length && list[0].score >= 0.6 && (list.length === 1 || list[0].score - list[1].score >= 0.1)) chosen.set(i, list[0]);
      }
      const ids = [...new Set([...chosen.values()].map((c) => c.id))];
      const obs = ids.length
        ? await q<{ entity_id: string; observation_kind: string; value_state: string; amount: string | null; currency: string | null; basis: string | null; scope: string | null; quantity: string | null; unit: string | null; min_quantity: string | null; valid_to: string | null; observed_at: string }>(
            tx,
            sql`SELECT DISTINCT ON (o.entity_id, o.observation_kind, coalesce(o.price_list_scope, ''))
                  o.entity_id, o.observation_kind, o.value_state, o.amount::text, o.currency, o.basis, o.price_list_scope AS scope,
                  o.quantity::text, o.unit, o.min_quantity::text, o.valid_to, o.observed_at
                FROM knowledge_commercial_observations o
                WHERE o.workspace_id = ${ws} AND o.entity_id = ANY(${uuidArray(ids)}) AND o.is_current
                  AND o.observation_kind IN ('price', 'stock_sellable', 'stock_physical') AND ${obsVisible('o', projection)}
                ORDER BY o.entity_id, o.observation_kind, coalesce(o.price_list_scope, ''), o.observed_at DESC`,
          )
        : [];
      const obsBy = new Map<string, typeof obs>();
      for (const o of obs) obsBy.set(o.entity_id, [...(obsBy.get(o.entity_id) ?? []), o]);

      let matched = 0;
      const results = req.map((r) => {
        const item = input.items[r.i];
        const hit = chosen.get(r.i);
        if (!hit) {
          const candidates = (byItem.get(r.i) ?? []).map((c) => ({ entityId: c.id, code: c.entity_key, title: c.title, score: Number(c.score.toFixed(3)) }));
          return { ref: item.ref ?? null, query: item.query, status: candidates.length ? ('ambiguous' as const) : ('not_found' as const), candidates };
        }
        matched += 1;
        const o = obsBy.get(hit.id) ?? [];
        const prices = o
          .filter((x) => x.observation_kind === 'price')
          .map((x) => ({ scope: x.scope, state: x.value_state, amount: x.amount, currency: x.currency, basis: x.basis, minQuantity: x.min_quantity, validTo: x.valid_to, observedAt: x.observed_at }));
        const stockRow = o.find((x) => x.observation_kind === 'stock_sellable') ?? o.find((x) => x.observation_kind === 'stock_physical');
        const stock = stockRow ? { kind: stockRow.observation_kind, state: stockRow.value_state, quantity: stockRow.quantity, unit: stockRow.unit, observedAt: stockRow.observed_at } : null;
        const enough = r.qty && stock?.quantity != null ? Number(stock.quantity) >= Number(r.qty) : null;
        return {
          ref: item.ref ?? null,
          query: item.query,
          status: 'matched' as const,
          via: hit.via,
          entity: { entityId: hit.id, code: hit.entity_key, title: hit.title },
          prices,
          stock,
          requestedQuantity: r.qty,
          stockCovers: enough,
        };
      });
      return { total: req.length, matched, unmatched: req.length - matched, results };
    });
  }

  /* ---------------------------------------- “XYZ ka price kya hai?” ------ */

  async priceOf(ws: string, query: string, projection: Projection) {
    const candidates = await this.resolve(ws, priceSubject(query) || query, projection);
    if (!candidates.length) return { status: 'not_found' as const, query };
    const variants = candidates.filter((c) => c.entity_kind !== 'product_family');
    const families = candidates.filter((c) => c.entity_kind === 'product_family');
    const exact = candidates.filter((c) => c.via === 'exact');
    // A family name or several matches is not one price.
    if (families.length && !variants.length) {
      const children = await this.run(ws, (tx) =>
        q<{ id: string; entity_key: string; title: string }>(
          tx,
          sql`SELECT v.id, v.entity_key, v.title FROM knowledge_entities v WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${families[0].id}
              AND ${liveEntity('v', projection)} ORDER BY v.entity_key, v.id LIMIT 10`,
        ),
      );
      return { status: 'ambiguous' as const, reason: 'This name is a product family; choose a variant.', candidates: children.map((c) => ({ entityId: c.id, code: c.entity_key, title: c.title })) };
    }
    if (variants.length !== 1 || (exact.length === 0 && variants.length === 1 && (candidates[0] as { score?: number }).score! < 0.6)) {
      return { status: 'ambiguous' as const, reason: variants.length > 1 ? 'Several items match.' : 'Only a similar name matched; confirm the item.', candidates: variants.map((c) => ({ entityId: c.id, code: c.entity_key, title: c.title })) };
    }
    const entity = variants[0];
    const price = await this.run(ws, (tx) =>
      one<{ value_state: string; amount: string | null; currency: string | null; basis: string | null; price_list_scope: string | null; min_quantity: string | null; valid_to: string | null; observed_at: string; evidence_id: string }>(
        tx,
        sql`SELECT value_state, amount::text, currency, basis, price_list_scope, min_quantity::text, valid_to, observed_at, evidence_id
            FROM knowledge_commercial_observations o
            WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id} AND o.observation_kind = 'price' AND o.is_current AND ${obsVisible('o', projection)}
            ORDER BY o.observed_at DESC LIMIT 1`,
      ),
    );
    if (!price || price.value_state === 'unknown') return { status: 'unknown' as const, entity: { entityId: entity.id, code: entity.entity_key, title: entity.title } };
    const expired = price.valid_to && new Date(price.valid_to).getTime() < Date.now();
    const old = Date.now() - new Date(price.observed_at).getTime() > STALE_PRICE_DAYS * 86_400_000;
    return {
      status: expired || old ? ('stale' as const) : ('ok' as const),
      staleReason: expired ? 'Price validity has ended' : old ? `Last reported more than ${STALE_PRICE_DAYS} days ago` : null,
      entity: { entityId: entity.id, code: entity.entity_key, title: entity.title },
      price: { amount: price.amount, currency: price.currency, basis: price.basis, scope: price.price_list_scope, minQuantity: price.min_quantity, validTo: price.valid_to, observedAt: price.observed_at, evidenceId: price.evidence_id },
    };
  }

  /* ------------------- “Kya is product ke 1,000 variants hain?” -------- */

  async variants(ws: string, input: { familyId?: string; family?: string; projection: Projection; cursor?: string | null; limit?: number }) {
    const limit = Math.min(500, Math.max(1, input.limit ?? 100));
    const cursor = decodeCursor(input.cursor);
    return this.run(ws, async (tx) => {
      let familyId = input.familyId ?? null;
      if (!familyId && input.family) {
        const fam = await one<{ id: string }>(
          tx,
          sql`SELECT e.id FROM knowledge_entities e WHERE e.workspace_id = ${ws} AND e.entity_kind = 'product_family' AND ${liveEntity('e', input.projection)}
              AND (e.entity_key = ${`fam:${normalizeText(input.family)}`} OR lower(e.title) = ${input.family.trim().toLowerCase()}) LIMIT 1`,
        );
        familyId = fam?.id ?? null;
      }
      if (!familyId) return { status: 'not_found' as const, total: 0, items: [], nextCursor: null };
      // The total is a COUNT over the eligible set, never the length of a top-k list.
      const total = await one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM knowledge_entities v WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${familyId}
            AND v.entity_kind = 'product_variant' AND ${liveEntity('v', input.projection)}`,
      );
      const rows = await q<{ id: string; entity_key: string; title: string }>(
        tx,
        sql`SELECT v.id, v.entity_key, v.title FROM knowledge_entities v
            WHERE v.workspace_id = ${ws} AND v.parent_entity_id = ${familyId} AND v.entity_kind = 'product_variant' AND ${liveEntity('v', input.projection)}
            ${cursor ? sql`AND (v.entity_key, v.id) > (${cursor.key}, ${cursor.id}::uuid)` : sql``}
            ORDER BY v.entity_key, v.id LIMIT ${limit + 1}`,
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        status: 'ok' as const,
        familyId,
        total: total?.n ?? 0,
        items: page.map((r) => ({ entityId: r.id, code: r.entity_key, title: r.title })),
        nextCursor: rows.length > limit && last ? encodeCursor({ key: last.entity_key, id: last.id }) : null,
      };
    });
  }

  /* ---------------- “Kya is variant ki 1,000 units available hain?” ----- */

  async availability(ws: string, input: { entityId?: string; query?: string; quantity: string; projection: Projection }) {
    let entityId = input.entityId ?? null;
    if (!entityId && input.query) {
      const c = await this.resolve(ws, input.query, input.projection, ['product_variant', 'service_offering']);
      if (c.length !== 1) return { status: c.length ? ('ambiguous' as const) : ('not_found' as const), candidates: c.map((x) => ({ entityId: x.id, code: x.entity_key, title: x.title })) };
      entityId = c[0].id;
    }
    return this.run(ws, async (tx) => {
      const entity = await one<{ id: string; entity_kind: string; entity_key: string; title: string }>(
        tx,
        sql`SELECT e.id, e.entity_kind, e.entity_key, e.title FROM knowledge_entities e WHERE e.workspace_id = ${ws} AND e.id = ${entityId} AND ${liveEntity('e', input.projection)}`,
      );
      if (!entity) return { status: 'not_found' as const };
      const kinds = entity.entity_kind === 'service_offering' ? ['service_capacity'] : ['stock_sellable', 'stock_physical'];
      const rows = await q<{ observation_kind: string; value_state: string; quantity: string | null; unit: string | null; location: string | null; reservations_deducted: boolean | null; observed_at: string; evidence_id: string }>(
        tx,
        sql`SELECT observation_kind, value_state, quantity::text, unit, location, reservations_deducted, observed_at, evidence_id
            FROM knowledge_commercial_observations o
            WHERE o.workspace_id = ${ws} AND o.entity_id = ${entity.id} AND o.is_current AND ${obsVisible('o', input.projection)}
              AND o.observation_kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
            ORDER BY (o.observation_kind = 'stock_sellable') DESC, o.observed_at DESC`,
      );
      const best = rows.find((r) => r.value_state !== 'unknown');
      if (!best) return { status: 'unknown' as const, entity: { entityId: entity.id, code: entity.entity_key, title: entity.title }, reason: 'No quantity was reported for this item.' };
      const qty = best.value_state === 'zero' ? 0 : Number(best.quantity);
      const enough = qty >= Number(input.quantity);
      return {
        status: enough ? ('sufficient' as const) : ('insufficient' as const),
        entity: { entityId: entity.id, code: entity.entity_key, title: entity.title },
        requested: input.quantity,
        quantity: best.value_state === 'zero' ? '0' : best.quantity,
        unit: best.unit,
        location: best.location,
        basis: best.observation_kind === 'stock_sellable' ? 'sellable (reservations deducted)' : best.observation_kind === 'stock_physical' ? 'physical on hand (reservations NOT deducted)' : 'service capacity',
        observedAt: best.observed_at,
        evidenceId: best.evidence_id,
        caveat: best.observation_kind === 'stock_physical' ? 'Physical stock may include reserved units.' : null,
      };
    });
  }

  /* ------- “Naam nahi pata, 5 ghante non-stop udne wala chahiye.” ------- */

  /**
   * Typed capability check: only continuous airborne duration with an
   * exact or minimum qualifier, at or above the threshold, VERIFIES a match.
   * Everything else is returned with the reason it does not.
   */
  async continuousAirborne(ws: string, input: { minMinutes?: number; query?: string; projection: Projection }) {
    const minMinutes = input.minMinutes ?? Number(parseDuration(input.query ?? '').numeric ?? NaN);
    if (!Number.isFinite(minMinutes)) return { status: 'invalid_query' as const, items: [] };
    return this.run(ws, async (tx) => {
      const rows = await q<{ entity_id: string; entity_key: string; title: string; field_key: string; value_state: string; value_numeric: string | null; range_min: string | null; range_max: string | null; qualifier: string | null; conditions: Record<string, unknown>; evidence_id: string; raw: string | null; header: string[] }>(
        tx,
        sql`SELECT e.id AS entity_id, e.entity_key, e.title, f.field_key, f.value_state, f.value_numeric::text, f.range_min::text, f.range_max::text,
                   f.qualifier, f.conditions, f.evidence_id, ev.display_value AS raw, ev.header_path AS header
            FROM knowledge_facts f
            JOIN knowledge_entities e ON e.workspace_id = f.workspace_id AND e.id = f.entity_id
            JOIN knowledge_evidence ev ON ev.workspace_id = f.workspace_id AND ev.id = f.evidence_id
            WHERE f.workspace_id = ${ws} AND f.is_current AND f.unit = 'min' AND f.value_state = 'value' AND ${liveEntity('e', input.projection)}
              ${input.projection === 'buyer' ? sql`AND f.visibility <> 'internal_only'` : sql``}
            ORDER BY e.entity_key, f.field_key`,
      );
      const items = rows
        .filter((r) => AIRBORNE_KEY.test(r.field_key) || OTHER_MEASURE_KEY.test(r.field_key))
        .map((r) => {
          const label = `${r.field_key} ${(r.header ?? []).join(' ')} ${r.raw ?? ''} ${JSON.stringify(r.conditions ?? {})}`;
          const minutes = Number(r.value_numeric ?? r.range_min ?? 0);
          let verdict: 'verified' | 'below_threshold' | 'upper_bound_only' | 'typical_only' | 'not_continuous' | 'different_measure';
          if (OTHER_MEASURE_KEY.test(r.field_key) || !AIRBORNE_KEY.test(r.field_key)) verdict = 'different_measure';
          else if (NOT_CONTINUOUS.test(label)) verdict = 'not_continuous';
          else if (r.qualifier === 'up_to') verdict = 'upper_bound_only';
          else if (r.qualifier === 'typical' || r.qualifier === 'approx') verdict = 'typical_only';
          else if (r.qualifier === 'range') verdict = Number(r.range_min) >= minMinutes ? 'verified' : 'below_threshold';
          else verdict = minutes >= minMinutes ? 'verified' : 'below_threshold';
          return { entityId: r.entity_id, code: r.entity_key, title: r.title, fieldKey: r.field_key, minutes, qualifier: r.qualifier, rawValue: r.raw, verdict, evidenceId: r.evidence_id };
        });
      return { status: 'ok' as const, minMinutes, verified: items.filter((i) => i.verdict === 'verified'), considered: items };
    });
  }

  /* ------------------------------ similarity + lexical (fusion) --------- */

  async search(ws: string, input: { query: string; projection: Projection; k?: number }) {
    const k = Math.min(50, Math.max(1, input.k ?? 10));
    const model = this.ai.embeddingModel;
    // A Devanagari query is also matched in romanised form: catalogues and
    // buyers mix scripts, and the model links them weakly across scripts.
    const variants = queryVariants(input.query);
    const embedded = await this.ai.embedBatch(variants);
    if (embedded.model !== model) throw new Error('Query and documents must use the same embedding model');
    const vectors = embedded.vectors.map((v) => `[${v.join(',')}]`);
    const distance = vectors.length === 1
      ? sql`(emb.embedding <=> ${vectors[0]}::vector)`
      : sql`LEAST(${sql.join(vectors.map((v) => sql`(emb.embedding <=> ${v}::vector)`), sql`, `)})`;
    const tsQuery = sql`(${sql.join(variants.map((v) => sql`plainto_tsquery('simple', ${v})`), sql` || `)})`;
    return this.run(ws, async (tx) => {
      // Buyer search strictly reads 'buyer' chunks only (internal_only facts can
      // never enter buyer chunks). Internal search reads 'internal' chunks and
      // falls back to 'buyer' chunks for entities that have no separate internal
      // override (avoiding 2× duplicate vectors for identical public content).
      const projectionFilter =
        input.projection === 'buyer'
          ? sql`c.projection = 'buyer'`
          : sql`(c.projection = 'internal' OR (c.projection = 'buyer' AND (c.entity_id IS NULL OR NOT EXISTS (
                  SELECT 1 FROM knowledge_chunks ci
                  WHERE ci.workspace_id = c.workspace_id AND ci.source_id = c.source_id
                    AND ci.generation = c.generation AND ci.entity_id = c.entity_id
                    AND ci.projection = 'internal'
                ))))`;
      const read = sql`
        FROM knowledge_chunks c
        JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
        LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
        WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
          AND s.deleted_at IS NULL AND c.generation = s.active_generation
          AND (c.entity_id IS NULL OR e.status = 'active')`;
      const vectorHits = await q<{ chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null; distance: number }>(
        tx,
        sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id, ${distance}::float AS distance
            FROM knowledge_chunks c
            JOIN knowledge_embeddings emb ON emb.workspace_id = c.workspace_id AND emb.chunk_id = c.id AND emb.model = ${model}
            JOIN knowledge_sources s ON s.workspace_id = c.workspace_id AND s.id = c.source_id
            LEFT JOIN knowledge_entities e ON e.workspace_id = c.workspace_id AND e.id = c.entity_id
            WHERE c.workspace_id = ${ws} AND c.status = 'active' AND ${projectionFilter}
              AND s.deleted_at IS NULL AND c.generation = s.active_generation AND (c.entity_id IS NULL OR e.status = 'active')
            ORDER BY distance LIMIT ${k * 3}`,
      );
      const norm = normalizeText(variants[variants.length - 1]);
      const lexicalHits = await q<{ chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null; rank: number }>(
        tx,
        sql`SELECT c.id AS chunk_id, c.entity_id, e.title, c.content, c.evidence_id,
                   (ts_rank(to_tsvector('simple', c.content), ${tsQuery})
                    + COALESCE((SELECT max(similarity(a.alias_norm, ${norm})) FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id), 0))::float AS rank
            ${read}
              AND (to_tsvector('simple', c.content) @@ ${tsQuery}
                   OR EXISTS (SELECT 1 FROM knowledge_aliases a WHERE a.workspace_id = c.workspace_id AND a.entity_id = c.entity_id AND a.alias_norm % ${norm}))
            ORDER BY rank DESC LIMIT ${k * 3}`,
      );
      // Reciprocal rank fusion.
      const scores = new Map<string, { score: number; hit: { chunk_id: string; entity_id: string | null; title: string | null; content: string; evidence_id: string | null }; vectorRank?: number; lexicalRank?: number }>();
      vectorHits.forEach((h, i) => scores.set(h.chunk_id, { score: 1 / (60 + i), hit: h, vectorRank: i + 1 }));
      lexicalHits.forEach((h, i) => {
        const cur = scores.get(h.chunk_id);
        if (cur) {
          cur.score += 1 / (60 + i);
          cur.lexicalRank = i + 1;
        } else scores.set(h.chunk_id, { score: 1 / (60 + i), hit: h, lexicalRank: i + 1 });
      });
      return {
        model,
        queryVariants: variants,
        items: [...scores.values()]
          .sort((a, b) => b.score - a.score)
          .slice(0, k)
          .map((s) => ({ chunkId: s.hit.chunk_id, entityId: s.hit.entity_id, title: s.hit.title, content: s.hit.content, evidenceId: s.hit.evidence_id, score: s.score, vectorRank: s.vectorRank ?? null, lexicalRank: s.lexicalRank ?? null })),
      };
    });
  }
}

/**
 * The item named in a price question: "XYZ ka price kya hai?", "price of XYZ",
 * "XYZ ki rate?" → "XYZ". Only intent words are removed; the item text is kept.
 */
export function priceSubject(query: string): string {
  return query
    .trim()
    .replace(/[?？!.]+$/g, '')
    .replace(/^(what(?:'s| is)?\s+the\s+)?(price|rate|cost)\s+(of|for)\s+/i, '')
    .replace(/\s+(ka|ki|ke)\s+(price|rate|daam|dam|kimat|keemat|cost)(\s+(kya|kitna|kitni|kitne)(\s+(hai|h|he|hain))?)?$/i, '')
    .replace(/\s+(price|rate|cost)(\s+(kya|kitna|kitni)(\s+(hai|h|he))?)?$/i, '')
    .trim();
}
