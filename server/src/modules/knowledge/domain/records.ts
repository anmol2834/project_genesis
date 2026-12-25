/**
 * Turns staged rows / passages + approved column decisions into entity drafts:
 * typed facts, dated commercial observations, aliases and the exact evidence
 * cell or passage for each. Validation runs over EVERY row; nothing here
 * trusts a preview sample or a model score.
 */
import { createHash } from 'node:crypto';
import type { BusinessType } from '../../../infrastructure/database/schema/core.schema.js';
import type { StagedCell, StagedPassage } from '../parsing/types.js';
import type { KnowledgeCategorySlug } from './categories.js';
import {
  type CatalogKind,
  type FieldType,
  type TargetField,
  fieldByKey,
  inferInventoryClassification,
  isAccountingNonSellableRow,
  isSensitiveHeader,
  rowCatalogKind,
} from './field-schema.js';
import {
  type BillingBasis,
  type Currency,
  type NormalizedValue,
  normalizeText,
  parseBasis,
  parseBoolean,
  parseCurrencyCode,
  parseDate,
  parseDuration,
  parseIdentifier,
  parseInteger,
  parseList,
  parseMoney,
  parsePercent,
  parseQuantity,
  parseText,
} from './values.js';

export type EntityKind =
  | 'company_profile'
  | 'product_family'
  | 'product_variant'
  | 'service_offering'
  | 'policy_clause'
  | 'offer'
  | 'faq'
  | 'playbook_step'
  | 'brand_block'
  | 'reference_passage';

export type ObservationKind = 'price' | 'stock_physical' | 'stock_reserved' | 'stock_sellable' | 'service_capacity';

/** Where a value came from: a cell, a passage or a manual form field. */
export interface EvidenceDraft {
  locatorType: 'cell' | 'passage' | 'manual_field';
  sheetName?: string | null;
  regionKey?: string | null;
  cellAddress?: string | null;
  rowOrdinal?: number | null;
  columnOrdinal?: number | null;
  headerPath?: string[];
  page?: number | null;
  paragraph?: number | null;
  headingPath?: string[];
  fieldKey?: string | null;
  rawValue: string;
  rawType: string;
  displayValue: string;
  normalizedValue: string | null;
  decisionNote: string;
  stagedUnitId?: string | null;
}

export interface FactDraft {
  fieldKey: string;
  type: FieldType;
  value: NormalizedValue;
  visibility?: 'public' | 'buyer_facing' | 'internal_only';
  conditions?: Record<string, unknown>;
  evidence: EvidenceDraft;
}

export interface ObservationDraft {
  kind: ObservationKind;
  state: 'value' | 'zero' | 'unknown';
  amount: string | null;
  currency: Currency | null;
  quantity: string | null;
  unit: string | null;
  basis: BillingBasis | null;
  priceListScope: string | null;
  location: string | null;
  reservationsDeducted: boolean | null;
  validTo: string | null;
  evidence: EvidenceDraft;
}

export interface EntityDraft {
  kind: EntityKind;
  key: string;
  parent?: { kind: EntityKind; key: string; title: string; evidence: EvidenceDraft; explicit?: boolean } | null;
  title: string;
  summary: string;
  catalogKind: CatalogKind | null;
  language: string;
  audience: string;
  attributes: Record<string, unknown>;
  facts: FactDraft[];
  observations: ObservationDraft[];
  aliases: Array<{ alias: string; origin: 'source' | 'reviewer' | 'generated'; evidence: EvidenceDraft | null }>;
  /** Staged unit ids this entity was built from (row or passages). */
  unitIds: string[];
  primaryEvidence: EvidenceDraft;
}

export interface RowIssue {
  severity: 'blocking_error' | 'warning';
  code: string;
  message: string;
  cellAddress?: string;
  columnOrdinal?: number;
}

export interface ColumnDecision {
  id: string;
  ordinal: number;
  letter: string;
  headerPath: string[];
  outcome: 'mapped' | 'transform' | 'attribute' | 'ignored' | 'unresolved';
  targetField: string | null;
  attributeKey: string | null;
  attributeType: FieldType | null;
  unit: string | null;
  currency: Currency | null;
  basis: BillingBasis | null;
  transform: Record<string, unknown> | null;
  visibility?: 'public' | 'buyer_facing' | 'internal_only' | null;
}

export interface StagedRowUnit {
  id: string;
  regionKey: string;
  sheetName: string | null;
  sourceRow: number;
  hidden: boolean;
  cells: StagedCell[];
}

export interface BuildContext {
  categorySlug: KnowledgeCategorySlug;
  businessType: BusinessType | null;
  inferredSheetKind?: CatalogKind | 'mixed' | null;
  fields: readonly TargetField[];
  columns: readonly ColumnDecision[];
  importCurrency: Currency | null;
  currencyConfirmed: boolean;
}

export interface RowResult {
  unitId: string;
  sourceRow: number;
  entity: EntityDraft | null;
  issues: RowIssue[];
  outcome: 'accepted' | 'invalid' | 'needs_review' | 'excluded';
  reason: string | null;
}

export function detectLanguage(text: string): string {
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  return 'en';
}

export function hashKey(text: string): string {
  return createHash('sha256').update(normalizeText(text)).digest('hex').slice(0, 20);
}

function parseByType(type: FieldType, raw: string, col: ColumnDecision | null): NormalizedValue {
  switch (type) {
    case 'identifier':
      return parseIdentifier(raw);
    case 'text':
    case 'longtext':
      return parseText(raw);
    case 'list':
      return parseList(raw);
    case 'money':
      return parseMoney(raw);
    case 'currency': {
      const currency = parseCurrencyCode(raw);
      const base = parseText(raw);
      return currency ? { ...base, currency, text: currency } : base.state === 'blank' ? base : { ...base, state: 'invalid', note: `Unknown currency "${raw}"` };
    }
    case 'percent':
      return parsePercent(raw);
    case 'quantity': {
      const q = parseQuantity(raw);
      return q.unit === null && col?.unit ? { ...q, unit: col.unit } : q;
    }
    case 'integer':
      return parseInteger(raw);
    case 'duration': {
      const unit = col?.unit ?? '';
      const defaultMinutes = /^(h|hr|hrs|hour|hours)$/i.test(unit) ? 60 : /^(m|min|mins|minutes?)$/i.test(unit) ? 1 : /^days?$/i.test(unit) ? 1440 : null;
      return parseDuration(raw, defaultMinutes);
    }
    case 'date':
      return parseDate(raw);
    case 'basis': {
      const base = parseText(raw);
      if (base.state !== 'value') return base;
      const basis = parseBasis(raw) ?? parseBasis(`per ${raw}`);
      return basis ? { ...base, basis, text: basis } : { ...base, state: 'invalid', note: `Unknown billing basis "${raw}"` };
    }
    case 'boolean':
      return parseBoolean(raw);
    case 'item_type': {
      const base = parseText(raw);
      const kind = rowCatalogKind(raw);
      return kind ? { ...base, text: kind } : base.state === 'blank' ? base : { ...base, state: 'invalid', note: `"${raw}" is not product or service` };
    }
  }
}

function cellEvidence(unit: StagedRowUnit, cell: StagedCell | undefined, col: ColumnDecision, normalized: string | null, note: string): EvidenceDraft {
  return {
    locatorType: 'cell',
    sheetName: unit.sheetName,
    regionKey: unit.regionKey,
    cellAddress: cell?.a ?? `${col.letter}${unit.sourceRow}`,
    rowOrdinal: unit.sourceRow,
    columnOrdinal: col.ordinal,
    headerPath: col.headerPath,
    rawValue: cell?.raw ?? '',
    rawType: cell?.t ?? 'blank',
    displayValue: cell?.display ?? '',
    normalizedValue: normalized,
    decisionNote: note,
    stagedUnitId: unit.id,
  };
}

function normalizedDisplay(v: NormalizedValue): string | null {
  switch (v.state) {
    case 'blank':
      return null;
    case 'unknown':
      return 'unknown';
    case 'invalid':
      return null;
    default:
      if (v.rangeMin !== null) return `${v.rangeMin}–${v.rangeMax}${v.unit ? ` ${v.unit}` : ''}`;
      if (v.numeric !== null) {
        const q = v.qualifier && v.qualifier !== 'exact' ? `${v.qualifier} ` : '';
        return `${q}${v.currency ? `${v.currency} ` : ''}${v.numeric}${v.unit ? ` ${v.unit}` : ''}${v.basis ? ` (${v.basis})` : ''}`;
      }
      return v.text;
  }
}

const OBSERVATION_FIELDS: Record<string, { kind: ObservationKind; scope?: string }> = {
  'price.dealer_net': { kind: 'price', scope: 'dealer_net' },
  'price.list_mrp': { kind: 'price', scope: 'list_mrp' },
  'service.rate': { kind: 'price', scope: 'rate_card' },
  'catalog.price_or_rate': { kind: 'price', scope: 'catalog' },
  'stock.available': { kind: 'stock_sellable' },
  'stock.on_hand': { kind: 'stock_physical' },
  'stock.reserved': { kind: 'stock_reserved' },
  'service.capacity': { kind: 'service_capacity' },
};

/** Builds the draft for one catalogue / offer / FAQ / generic row. */
export function buildRow(unit: StagedRowUnit, ctx: BuildContext): RowResult {
  const issues: RowIssue[] = [];
  if (unit.hidden) {
    return { unitId: unit.id, sourceRow: unit.sourceRow, entity: null, issues, outcome: 'excluded', reason: 'Hidden row in the workbook' };
  }
  const values = new Map<string, { value: NormalizedValue; col: ColumnDecision; cell: StagedCell | undefined; type: FieldType }>();
  const attributes: FactDraft[] = [];
  for (const col of ctx.columns) {
    const cell = unit.cells.find((c) => c.c === col.ordinal);
    const raw = cell?.display ?? '';
    if (cell?.t === 'formula' && raw === '' && (col.outcome === 'mapped' || col.outcome === 'attribute')) {
      issues.push({
        severity: 'warning',
        code: 'formula_without_value',
        message: `${cell.a} has a formula with no saved result; it was not calculated.`,
        cellAddress: cell.a,
        columnOrdinal: col.ordinal,
      });
    }
    if (col.outcome === 'mapped' || col.outcome === 'transform') {
      const field = fieldByKey(ctx.fields, col.targetField);
      if (!field) continue;
      const value = parseByType(field.type, raw, col);
      values.set(field.key, { value, col, cell, type: field.type });
      if (value.state === 'invalid') {
        issues.push({
          severity: field.critical ? 'blocking_error' : 'warning',
          code: 'invalid_value',
          message: `${cell?.a ?? col.letter}: ${value.note ?? 'value could not be read'} (${field.label}).`,
          cellAddress: cell?.a,
          columnOrdinal: col.ordinal,
        });
      }
    } else if (col.outcome === 'attribute' && col.attributeKey) {
      const type = col.attributeType ?? 'text';
      const value = parseByType(type, raw, col);
      if (value.state === 'blank') continue;
      const sensitive = isSensitiveHeader(col.headerPath.join(' ')) || col.visibility === 'internal_only';
      attributes.push({
        fieldKey: col.attributeKey,
        type,
        value,
        ...(sensitive ? { visibility: 'internal_only' as const } : {}),
        evidence: cellEvidence(unit, cell, col, normalizedDisplay(value), `Kept as workspace attribute "${col.headerPath.join(' / ')}"`),
      });
    }
  }
  const text = (key: string) => {
    const v = values.get(key)?.value;
    return v && v.state === 'value' ? (v.text ?? v.numeric ?? '') : '';
  };

  let kind: EntityKind;
  let catalogKind: CatalogKind | null = null;
  let key = '';
  let title = '';
  let parent: EntityDraft['parent'] = null;

  switch (ctx.categorySlug) {
    case 'products-services': {
      const rawItemTypeCell = values.get('catalog.item_type')?.cell;
      const rawItemTypeDisplay = (rawItemTypeCell?.display || rawItemTypeCell?.raw || values.get('catalog.item_type')?.value.text || '').trim();
      const explicitRowKind = rowCatalogKind(rawItemTypeDisplay);
      const classification =
        inferInventoryClassification(rawItemTypeDisplay) ??
        inferInventoryClassification(values.get('product.category')?.value.text);
      if (ctx.businessType === 'product') {
        catalogKind = 'product';
      } else if (ctx.businessType === 'service') {
        catalogKind = 'service';
      } else if (explicitRowKind) {
        catalogKind = explicitRowKind;
      } else if (ctx.inferredSheetKind === 'product' || ctx.inferredSheetKind === 'service') {
        catalogKind = ctx.inferredSheetKind;
      } else {
        // Row-level inference fallback for mixed sheets without an explicit item_type column
        const hasProductSignal = Boolean(
          text('product.sku') ||
            values.get('stock.available')?.value.state === 'value' ||
            values.get('stock.on_hand')?.value.state === 'value' ||
            text('tax.hsn') ||
            classification === 'finished_goods' ||
            classification === 'spare_parts' ||
            classification === 'raw_material',
        );
        const hasServiceSignal = Boolean(
          text('service.code') ||
            values.get('service.billing_basis')?.value.basis ||
            parseBasis(values.get('catalog.unit_or_basis')?.value.text ?? '') ||
            text('tax.sac') ||
            classification === 'service_contract',
        );
        if (hasProductSignal && !hasServiceSignal) catalogKind = 'product';
        else if (hasServiceSignal && !hasProductSignal) catalogKind = 'service';
        else {
          return {
            unitId: unit.id,
            sourceRow: unit.sourceRow,
            entity: null,
            issues: [...issues, { severity: 'blocking_error', code: 'item_type_missing', message: `Row ${unit.sourceRow}: say whether this is a product or a service.` }],
            outcome: 'needs_review',
            reason: 'Offering kind (product or service) is not stated',
          };
        }
      }
      const code = text('product.sku') || text('service.code') || text('catalog.code');
      const name = text('product.name') || text('service.name') || text('catalog.name');
      const variant = text('product.variant');
      if (!code && !name) {
        return {
          unitId: unit.id,
          sourceRow: unit.sourceRow,
          entity: null,
          issues: [...issues, { severity: 'warning', code: 'missing_identity', message: `Row ${unit.sourceRow} has no code or name.` }],
          outcome: 'invalid',
          reason: 'No code or name to identify the row',
        };
      }
      if (catalogKind === 'product') {
        kind = 'product_variant';
        key = code || `name:${normalizeText(name)}|${normalizeText(variant)}`;
        title = [name || code, variant].filter(Boolean).join(' — ');
        const explicitFamily = text('product.family');
        const familyName = explicitFamily || name || code;
        const familyCol = values.get('product.family') ?? values.get('product.name') ?? values.get('catalog.name');
        parent = {
          kind: 'product_family',
          key: `fam:${normalizeText(familyName)}`,
          title: familyName,
          explicit: Boolean(explicitFamily || variant),
          evidence: familyCol
            ? cellEvidence(unit, familyCol.cell, familyCol.col, familyName, 'Product family')
            : cellEvidence(unit, undefined, ctx.columns[0], familyName, 'Product family'),
        };
      } else {
        kind = 'service_offering';
        key = code || `name:${normalizeText(name)}`;
        title = name || code;
      }
      break;
    }
    case 'coupons-offers': {
      kind = 'offer';
      const code = text('offer.code');
      const offerTitle = text('offer.title');
      if (!code && !offerTitle) {
        return { unitId: unit.id, sourceRow: unit.sourceRow, entity: null, issues, outcome: 'invalid', reason: 'No offer code or title' };
      }
      key = code || `title:${normalizeText(offerTitle)}`;
      title = offerTitle || code;
      break;
    }
    case 'faqs-playbooks': {
      kind = 'faq';
      const q = text('faq.question');
      const a = text('faq.answer');
      if (!q || !a) {
        return {
          unitId: unit.id,
          sourceRow: unit.sourceRow,
          entity: null,
          issues: [...issues, { severity: 'warning', code: 'faq_incomplete', message: `Row ${unit.sourceRow} needs both a question and an answer.` }],
          outcome: 'invalid',
          reason: 'Question or answer missing',
        };
      }
      key = `q:${hashKey(q)}`;
      title = q;
      break;
    }
    default: {
      kind = 'reference_passage';
      const id = text('record.id');
      const recordTitle = text('record.title') || text('record.content').slice(0, 80);
      if (!recordTitle) return { unitId: unit.id, sourceRow: unit.sourceRow, entity: null, issues, outcome: 'invalid', reason: 'Empty row' };
      key = id || `rec:${hashKey(`${recordTitle}|${text('record.content')}`)}`;
      title = recordTitle;
    }
  }

  const facts: FactDraft[] = [];
  const observations: ObservationDraft[] = [];
  const aliases: EntityDraft['aliases'] = [];
  const currencyCol = values.get('price.currency');
  const rowCurrency = currencyCol?.value.currency ?? null;
  const basisCol = values.get('service.billing_basis');
  let rowBasis: BillingBasis | null = basisCol?.value.basis ?? null;
  if (!rowBasis && ctx.categorySlug === 'products-services' && catalogKind === 'service') {
    rowBasis = parseBasis(values.get('catalog.unit_or_basis')?.value.text ?? '') ?? null;
  }
  const validTo = values.get('price.valid_until')?.value.text ?? null;

  for (const [fieldKey, entry] of values) {
    if (fieldKey === 'catalog.item_type') continue;
    let { value } = entry;
    const { col, cell, type } = entry;
    // Hybrid columns resolve to the row's kind.
    if (type === 'money') {
      const currency = value.currency ?? col.currency ?? rowCurrency ?? (ctx.currencyConfirmed ? ctx.importCurrency : null);
      const basis = value.basis ?? col.basis ?? rowBasis ?? (catalogKind === 'product' ? 'per_unit' : null);
      value = { ...value, currency, basis };
      if ((value.state === 'value' || value.state === 'zero') && !currency) {
        issues.push({
          severity: 'blocking_error',
          code: 'currency_unconfirmed',
          message: `${cell?.a ?? col.letter}: no currency is stated. Confirm the file currency.`,
          cellAddress: cell?.a,
          columnOrdinal: col.ordinal,
        });
      }
      if ((value.state === 'value' || value.state === 'zero') && catalogKind === 'service' && !basis && OBSERVATION_FIELDS[fieldKey]) {
        issues.push({
          severity: 'blocking_error',
          code: 'basis_unknown',
          message: `${cell?.a ?? col.letter}: is this rate per hour, per visit or per project?`,
          cellAddress: cell?.a,
          columnOrdinal: col.ordinal,
        });
      }
    }
    const fieldLabel = fieldByKey(ctx.fields, fieldKey)?.label ?? fieldKey;
    if (fieldKey === 'catalog.stock_or_area' && catalogKind === 'product' && value.state !== 'blank') {
      const qVal = parseQuantity(cell?.display ?? '');
      const colUnit = col.unit ?? values.get('product.unit')?.value.text ?? values.get('catalog.unit_or_basis')?.value.text ?? null;
      const qtyNorm: NormalizedValue = qVal.unit === null && colUnit ? { ...qVal, unit: colUnit } : qVal;
      if (qtyNorm.state !== 'invalid') {
        value = qtyNorm;
        const headerText = col.headerPath.join(' ');
        const reservationsDeducted =
          col.transform && typeof col.transform.reservationsDeducted === 'boolean'
            ? col.transform.reservationsDeducted
            : /\b(available|sellable|free[\s_]?stock)\b/i.test(headerText)
              ? true
              : null;
        const obsKind: ObservationKind = reservationsDeducted ? 'stock_sellable' : 'stock_physical';
        const stockState: ObservationDraft['state'] =
          qtyNorm.state === 'value' ? 'value' : qtyNorm.state === 'zero' ? 'zero' : 'unknown';
        observations.push({
          kind: obsKind,
          state: stockState,
          amount: null,
          currency: null,
          quantity: qtyNorm.numeric,
          unit: qtyNorm.unit,
          basis: null,
          priceListScope: null,
          location: values.get('stock.location')?.value.text ?? null,
          reservationsDeducted,
          validTo: null,
          evidence: cellEvidence(unit, cell, col, normalizedDisplay(value), `Mapped to ${fieldLabel}`),
        });
      }
    } else if (fieldKey === 'catalog.stock_or_area' && catalogKind === 'service' && value.state !== 'blank') {
      const headerText = col.headerPath.join(' ');
      if (/\b(capacity|slots?)\b/i.test(headerText)) {
        const capVal = parseQuantity(cell?.display ?? '');
        if (capVal.state === 'value' || capVal.state === 'zero') {
          observations.push({
            kind: 'service_capacity',
            state: capVal.state === 'zero' ? 'zero' : 'value',
            amount: null,
            currency: null,
            quantity: capVal.numeric,
            unit: capVal.unit ?? col.unit ?? 'slots',
            basis: null,
            priceListScope: null,
            location: null,
            reservationsDeducted: null,
            validTo: null,
            evidence: cellEvidence(unit, cell, col, normalizedDisplay(capVal), `Mapped to ${fieldLabel}`),
          });
        }
      }
    }
    const evidence = cellEvidence(unit, cell, col, normalizedDisplay(value), `Mapped to ${fieldLabel}`);
    facts.push({ fieldKey, type, value, evidence });

    const obs = OBSERVATION_FIELDS[fieldKey];
    if (obs && value.state !== 'invalid') {
      let obsKind = obs.kind;
      let reservationsDeducted: boolean | null = null;
      if (fieldKey === 'stock.on_hand' && col.transform && typeof col.transform.reservationsDeducted === 'boolean') {
        reservationsDeducted = col.transform.reservationsDeducted;
        if (reservationsDeducted) obsKind = 'stock_sellable';
      }
      if (fieldKey === 'stock.available') reservationsDeducted = true;
      const state: ObservationDraft['state'] = value.state === 'value' ? 'value' : value.state === 'zero' ? 'zero' : 'unknown';
      const isPrice = obsKind === 'price';
      observations.push({
        kind: obsKind,
        state: isPrice && state !== 'unknown' && !value.currency ? 'unknown' : state,
        amount: isPrice ? (value.numeric ?? value.rangeMin) : null,
        currency: isPrice ? value.currency : null,
        quantity: isPrice ? null : value.numeric,
        unit: value.unit ?? (isPrice ? null : (values.get('product.unit')?.value.text ?? null)),
        basis: isPrice ? value.basis : null,
        priceListScope: obs.scope ?? null,
        location: values.get('stock.location')?.value.text ?? null,
        reservationsDeducted,
        validTo,
        evidence,
      });
    }
    if ((fieldKey === 'product.aliases' || fieldKey === 'service.aliases') && value.text) {
      for (const alias of value.text.split('; ').filter(Boolean)) aliases.push({ alias, origin: 'source', evidence });
    }
  }
  facts.push(...attributes);

  // Name and code are discovery aliases backed by their own cells.
  for (const field of ['product.name', 'service.name', 'catalog.name', 'product.sku', 'service.code', 'catalog.code', 'offer.code']) {
    const entry = values.get(field);
    if (entry && entry.value.state === 'value' && entry.value.text) {
      aliases.push({ alias: entry.value.text, origin: 'source', evidence: cellEvidence(unit, entry.cell, entry.col, entry.value.text, 'Name / code') });
    }
  }

  const summaryField = text('details.specs') || text('service.scope') || text('catalog.description') || text('faq.answer') || text('offer.eligibility') || text('record.content');
  const keyEntry = values.get('product.sku') ?? values.get('service.code') ?? values.get('catalog.code') ?? values.get('offer.code') ?? values.get('faq.question') ?? values.get('record.title') ?? values.get('product.name') ?? values.get('service.name') ?? values.get('catalog.name') ?? values.get('offer.title') ?? values.get('record.content');
  const primaryEvidence = keyEntry
    ? cellEvidence(unit, keyEntry.cell, keyEntry.col, title, 'Row identity')
    : cellEvidence(unit, undefined, ctx.columns[0], title, 'Row identity');
  const language = detectLanguage(`${title} ${summaryField}`);

  const rawItemTypeEntry = values.get('catalog.item_type');
  const attrItemTypeFact = attributes.find((a) =>
    /^attr\.(?:product_type|item_type|inventory_type|goods_type|material_type|classification)$/i.test(a.fieldKey),
  );
  const rawItemTypeStr =
    (rawItemTypeEntry?.cell?.display || rawItemTypeEntry?.cell?.raw || rawItemTypeEntry?.value.text || '').trim() ||
    (attrItemTypeFact?.value.text ?? '').trim() ||
    null;
  const rawCatStr = (values.get('product.category')?.cell?.display ?? values.get('product.category')?.value.text ?? '').trim() || null;
  const hasPriceObs = observations.some((o) => o.kind === 'price' && o.state !== 'unknown' && o.amount !== null);
  const accountingRow = ctx.categorySlug === 'products-services' && isAccountingNonSellableRow(title, key, hasPriceObs);

  const typeClass = inferInventoryClassification(rawItemTypeStr);
  const catClass = inferInventoryClassification(rawCatStr);
  const titleLooksSpareOrRaw = /\b(?:spare\s*parts?|replacement\s*(?:part|motor|pcb|sensor|board|kit|valve|coil|element|body)|white\s+body\s+for|body\s+for\s+[a-z0-9-]+|full\s+body|only\s+body|binding\s+wire|raw\s+material|concealed\s+body|suitable\s+(?:only\s+)?for\s+(?:model\s+)?[a-z0-9-]+|for\s+model\s+[a-z0-9-]+|\b(?:motor|pcb|controller|cartridge|gasket|o-?ring|seal|belt|hinge|clamp|hook|bracket|screw|bolt|nut|cable|wire|diode|switch|capacitor|resistor|transistor|relay|solenoid|sensor\s+kit|transformer|adapter)\b)\b/i.test(
    title,
  );
  // Protect finished catalog products when an ERP export stamps a default
  // "Spare Parts" product type onto non-spare categories & titles (e.g., a
  // complete "Hand Dryer" or "Automatic Sensor Tap"). Emit a warning instead
  // of locking the item out as non-quotable.
  const spareTypeConflictsWithFinishedProduct =
    !accountingRow &&
    typeClass === 'spare_parts' &&
    catClass === null &&
    !titleLooksSpareOrRaw &&
    Boolean(rawCatStr) &&
    !/\b(?:raw|spare|component|part|tool|wire|cable|hardware|consumable|packing|packaging)\b/i.test(rawCatStr ?? '');

  const classificationMeta = accountingRow
    ? 'non_sellable'
    : spareTypeConflictsWithFinishedProduct
      ? null
      : typeClass === 'finished_goods' && catClass === 'spare_parts'
        ? 'spare_parts'
        : typeClass === 'finished_goods' && catClass === 'raw_material'
          ? 'raw_material'
          : (typeClass ?? catClass);

  // Preserve raw inventory role string (e.g. "Finish Goods", "Spare Parts", "Raw Material", "Service Item")
  // as additive facts so downstream retrieval and relevance verification ALWAYS see source truth!
  if (rawItemTypeEntry && rawItemTypeStr) {
    const rawVal = parseText(rawItemTypeStr);
    facts.push({
      fieldKey: 'item_type',
      type: 'text',
      value: rawVal,
      evidence: cellEvidence(unit, rawItemTypeEntry.cell, rawItemTypeEntry.col, rawItemTypeStr, 'Preserved raw inventory type'),
    });
  }
  if (classificationMeta) {
    facts.push({
      fieldKey: 'inventory_role',
      type: 'text',
      value: parseText(classificationMeta),
      evidence: primaryEvidence,
    });
  }

  // Expose type/category/title conflicts and non-sellable accounting rows in preview & approval warnings
  if (accountingRow) {
    issues.push({
      severity: 'warning',
      code: 'non_sellable_accounting_row',
      message: `Row ${unit.sourceRow} ("${title}") looks like an accounting/adjustment row and is flagged non-sellable.`,
    });
  } else if (ctx.categorySlug === 'products-services') {
    if (classificationMeta === 'finished_goods' && titleLooksSpareOrRaw) {
      issues.push({
        severity: 'warning',
        code: 'inventory_role_conflict',
        message: `Row ${unit.sourceRow} ("${title}") is labeled "${rawItemTypeStr ?? rawCatStr}" (finished goods) but its title indicates a spare part or raw material.`,
      });
    } else if (spareTypeConflictsWithFinishedProduct) {
      issues.push({
        severity: 'warning',
        code: 'inventory_role_conflict',
        message: `Row ${unit.sourceRow} ("${title}") is labeled "${rawItemTypeStr}" but sits in category "${rawCatStr}" with no spare-part indicator.`,
      });
    }
  }

  const entity: EntityDraft = {
    kind,
    key,
    parent,
    title,
    summary: summaryField.slice(0, 2_000),
    catalogKind,
    language: text('faq.language') ? text('faq.language').slice(0, 10).toLowerCase() : language,
    audience: text('faq.audience') || 'all',
    attributes: {
      sourceRow: unit.sourceRow,
      sheet: unit.sheetName,
      ...(classificationMeta ? { inventoryClassification: classificationMeta, inventoryRoleVersion: 1 } : {}),
      ...(rawItemTypeStr ? { inventoryRoleRaw: rawItemTypeStr } : {}),
    },
    facts,
    observations,
    aliases,
    unitIds: [unit.id],
    primaryEvidence,
  };
  const blocking = issues.some((i) => i.severity === 'blocking_error');
  return { unitId: unit.id, sourceRow: unit.sourceRow, entity, issues, outcome: blocking ? 'needs_review' : 'accepted', reason: blocking ? issues.find((i) => i.severity === 'blocking_error')!.message : null };
}

/** Cross-row checks: duplicate identities, offer conflicts, conflicting units. */
export function crossRowIssues(
  results: RowResult[],
  ctx: BuildContext,
  options: { resolveDuplicates?: boolean } = {},
): Array<RowIssue & { rows: number[]; key: string }> {
  const out: Array<RowIssue & { rows: number[]; key: string }> = [];
  const byKey = new Map<string, RowResult[]>();
  for (const r of results) {
    if (!r.entity) continue;
    const k = `${r.entity.kind}|${r.entity.key}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const signature = (e: EntityDraft) =>
    JSON.stringify({
      title: e.title,
      summary: e.summary,
      catalogKind: e.catalogKind ?? null,
      facts: (e.facts ?? [])
        .map((f) => [
          f.fieldKey,
          f.value.state,
          f.value.numeric,
          f.value.rangeMin,
          f.value.rangeMax,
          f.value.text,
          f.value.unit,
          f.value.currency,
          f.value.basis,
          f.value.qualifier,
          f.conditions ?? {},
        ])
        .sort(),
      observations: (e.observations ?? [])
        .map((o) => [
          o.kind,
          o.state,
          o.amount,
          o.currency,
          o.quantity,
          o.unit,
          o.basis,
          o.priceListScope,
          o.location,
          o.reservationsDeducted,
          o.validTo,
        ])
        .sort(),
    });
  for (const [k, group] of byKey) {
    if (group.length < 2) continue;
    const distinct = new Set(group.map((r) => signature(r.entity!)));
    if (distinct.size > 1) {
      out.push({
        key: `dup:${k}`,
        severity: 'blocking_error',
        code: ctx.categorySlug === 'coupons-offers' ? 'offer_conflict' : 'duplicate_identity',
        message: `"${group[0].entity!.title}" appears on rows ${group.map((r) => r.sourceRow).join(', ')} with conflicting values. Keep one row or give each its own code.`,
        rows: group.map((r) => r.sourceRow),
      });
      for (const r of group) {
        r.outcome = 'needs_review';
        r.reason = 'Conflicting duplicate of another row';
      }
    } else {
      // Exact identical duplicates: keep one cleanly; record informational auto-resolution when configured.
      const ordered = [...group].sort((a, b) => a.sourceRow - b.sourceRow);
      for (const r of ordered.slice(0, -1)) {
        r.outcome = 'excluded';
        r.reason = options.resolveDuplicates
          ? `Exact duplicate of "${ordered.at(-1)!.entity!.title}": identical row ${ordered.at(-1)!.sourceRow} was kept`
          : `Exact duplicate of row ${ordered.at(-1)!.sourceRow}`;
        r.entity = null;
      }
      if (options.resolveDuplicates) {
        out.push({
          key: `dupauto:${k}`,
          severity: 'warning',
          code: 'duplicate_auto_resolved',
          message: `"${ordered.at(-1)!.entity!.title}" appeared identically on rows ${ordered.map((r) => r.sourceRow).join(', ')}; kept single copy (row ${ordered.at(-1)!.sourceRow}).`,
          rows: ordered.map((r) => r.sourceRow),
        });
      }
    }
  }
  // Mixed unit families within one quantity/duration column.
  for (const col of ctx.columns) {
    const field = fieldByKey(ctx.fields, col.targetField);
    if (!field || (field.type !== 'quantity' && field.type !== 'money')) continue;
    const units = new Set<string>();
    const currencies = new Set<string>();
    for (const r of results) {
      const fact = r.entity?.facts.find((f) => f.fieldKey === field.key);
      if (fact?.value.unit) units.add(fact.value.unit);
      if (fact?.value.currency) currencies.add(fact.value.currency);
    }
    if (units.size > 1) {
      out.push({
        key: `units:${col.ordinal}`,
        severity: field.critical ? 'blocking_error' : 'warning',
        code: 'conflicting_units',
        message: `${field.label} mixes units (${[...units].join(', ')}). Split the column or confirm each unit.`,
        rows: [],
        columnOrdinal: col.ordinal,
      });
    }
    if (currencies.size > 1) {
      out.push({
        key: `currency:${col.ordinal}`,
        severity: 'warning',
        code: 'mixed_currencies',
        message: `${field.label} contains ${[...currencies].join(' and ')} amounts. Each amount keeps its own currency.`,
        rows: [],
        columnOrdinal: col.ordinal,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------ documents -- */

export interface PassageUnit extends StagedPassage {
  id: string;
  regionKey: string;
}

function passageEvidence(p: PassageUnit, note: string): EvidenceDraft {
  return {
    locatorType: 'passage',
    regionKey: p.regionKey,
    page: p.page,
    paragraph: p.paragraph,
    headingPath: p.headingPath,
    rawValue: p.text,
    rawType: 'string',
    displayValue: p.text,
    normalizedValue: null,
    decisionNote: note,
    stagedUnitId: p.id,
  };
}

const MONEY_IN_TEXT = /(₹|rs\.?|inr|\$|usd|€|eur)\s?\d[\d,]*(\.\d+)?/gi;
const PLACEHOLDER_RE = /\{\{\s*[\w.]+\s*\}\}/g;

function textFact(fieldKey: string, text: string, evidence: EvidenceDraft, conditions?: Record<string, unknown>): FactDraft {
  return { fieldKey, type: 'longtext', value: parseText(text), evidence, conditions };
}

function emptyEntity(kind: EntityKind, key: string, title: string, first: PassageUnit, note: string): EntityDraft {
  return {
    kind,
    key,
    parent: null,
    title: title.slice(0, 300),
    summary: '',
    catalogKind: null,
    language: 'en',
    audience: 'all',
    attributes: { headingPath: first.headingPath },
    facts: [],
    observations: [],
    aliases: [],
    unitIds: [],
    primaryEvidence: passageEvidence(first, note),
  };
}

/** Groups passages into clauses / FAQs / playbook steps / brand blocks. */
export function buildDocumentEntities(categorySlug: KnowledgeCategorySlug, passages: PassageUnit[]): EntityDraft[] {
  const body = passages.filter((p) => p.kind !== 'heading');
  const entities: EntityDraft[] = [];

  if (categorySlug === 'faqs-playbooks') {
    let current: EntityDraft | null = null;
    for (const p of body) {
      const isQuestion = /\?\s*$/.test(p.text) || /^(q\s*[:.)-]|question\s*[:.-])/i.test(p.text);
      if (isQuestion) {
        const q = p.text.replace(/^(q\s*[:.)-]|question\s*[:.-])\s*/i, '');
        current = emptyEntity('faq', `q:${hashKey(q)}`, q, p, 'Question');
        current.facts.push(textFact('faq.question', q, passageEvidence(p, 'Question')));
        current.unitIds.push(p.id);
        current.language = detectLanguage(q);
        entities.push(current);
        continue;
      }
      if (current && current.kind === 'faq') {
        const a = p.text.replace(/^(a\s*[:.)-]|answer\s*[:.-])\s*/i, '');
        const fieldKey = p.kind === 'exception' ? 'faq.condition' : 'faq.answer';
        const existing = current.facts.find((f) => f.fieldKey === fieldKey);
        if (existing && fieldKey === 'faq.answer') {
          // Multi-paragraph answers stay one answer with all their passages as evidence.
          current.facts.push(textFact(`faq.answer.${current.facts.length}`, a, passageEvidence(p, 'Answer (continued)')));
        } else {
          current.facts.push(textFact(fieldKey, a, passageEvidence(p, fieldKey === 'faq.condition' ? 'Condition' : 'Answer')));
        }
        current.summary = (current.summary ? `${current.summary} ` : '') + a;
        current.unitIds.push(p.id);
        continue;
      }
      // Not Q/A: steps of a playbook under their heading.
      const heading = p.headingPath.join(' > ') || 'Playbook';
      const step = emptyEntity('playbook_step', `step:${hashKey(`${heading}|${p.ordinal}`)}`, `${heading}: ${p.text.slice(0, 80)}`, p, 'Playbook step');
      step.facts.push(textFact('playbook.step', p.text, passageEvidence(p, 'Playbook step'), { heading }));
      step.summary = p.text;
      step.unitIds.push(p.id);
      step.attributes.stepOrdinal = p.ordinal;
      entities.push(step);
    }
    // A question without an answer is not an approved Q/A pair.
    return entities.filter((e) => e.kind !== 'faq' || e.facts.some((f) => f.fieldKey === 'faq.answer'));
  }

  // Policies, brand and other documents: one entity per deepest heading.
  const groups = new Map<string, PassageUnit[]>();
  for (const p of body) {
    const k = p.headingPath.length ? p.headingPath.join(' > ') : `para:${p.ordinal}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  for (const [path, group] of groups) {
    const first = group[0];
    const kind: EntityKind = categorySlug === 'policies-sla' ? 'policy_clause' : categorySlug === 'brand-collateral' ? 'brand_block' : 'reference_passage';
    const entity = emptyEntity(kind, `${kind === 'policy_clause' ? 'clause' : 'block'}:${hashKey(path)}`, first.headingPath.at(-1) ?? first.text.slice(0, 80), first, 'Section');
    const exceptions: Array<{ text: string; paragraph: number | null; page: number | null }> = [];
    group.forEach((p, index) => {
      if (p.kind === 'exception') {
        // An exception belongs to the clause it sits under; keep that link explicit.
        exceptions.push({ text: p.text, paragraph: p.paragraph, page: p.page });
        entity.facts.push(textFact(`clause.exception.${exceptions.length}`, p.text, passageEvidence(p, `Exception to "${entity.title}"`), { appliesToClause: path }));
      } else {
        entity.facts.push(textFact(index === 0 ? (kind === 'brand_block' ? 'brand.text' : 'clause.text') : `${kind === 'brand_block' ? 'brand.text' : 'clause.text'}.${index}`, p.text, passageEvidence(p, kind === 'brand_block' ? 'Template block' : 'Clause text')));
      }
      entity.unitIds.push(p.id);
    });
    const fullText = group.map((p) => p.text).join('\n');
    entity.summary = fullText.slice(0, 2_000);
    entity.language = detectLanguage(fullText);
    entity.attributes = {
      headingPath: first.headingPath,
      clausePath: path,
      exceptions,
      pages: [...new Set(group.map((p) => p.page).filter((x) => x !== null))],
    };
    if (kind === 'policy_clause') {
      // A passage describes a policy; it can never execute one.
      entity.attributes.executable = false;
      const applies = /applies? to\s*[:-]?\s*([^.]+)/i.exec(fullText)?.[1];
      if (applies) entity.attributes.applicability = applies.trim();
    }
    if (kind === 'brand_block') {
      entity.attributes.placeholders = [...new Set(fullText.match(PLACEHOLDER_RE) ?? [])];
      const samples = fullText.match(MONEY_IN_TEXT) ?? [];
      // Example prices in templates are illustrations, never commercial observations.
      entity.attributes.samplePrices = samples;
      if (samples.length) entity.attributes.samplePriceNote = 'Sample amounts in this template carry no pricing authority.';
      entity.attributes.channel = /email/i.test(path) ? 'email' : /quote|proposal/i.test(path) ? 'quote' : /whatsapp/i.test(path) ? 'whatsapp' : 'general';
    }
    entities.push(entity);
  }
  return entities;
}

export { parseCurrencyCode };
