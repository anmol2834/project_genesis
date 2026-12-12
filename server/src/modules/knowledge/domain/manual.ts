/**
 * Manual entries become versioned submissions with field-level evidence:
 * every fact cites the exact form field (and the submission version) it
 * came from. Same entity model and publication path as uploads.
 */
import type { KnowledgeCategorySlug, Visibility } from './categories.js';
import type { EntityDraft, EvidenceDraft, FactDraft, ObservationDraft } from './records.js';
import { detectLanguage, hashKey } from './records.js';
import {
  type BillingBasis,
  type Currency,
  type NormalizedValue,
  normalizeText,
  parseCurrencyCode,
  parseDate,
  parseDuration,
  parseList,
  parseMoney,
  parsePercent,
  parseText,
} from './values.js';

export interface ServiceSubmission {
  kind: 'service';
  serviceCode: string;
  serviceName: string;
  scopeSummary: string;
  exclusions: string;
  billingBasis: 'hourly' | 'per_visit' | 'fixed_milestone';
  durationMinutes: number;
  serviceAreas: string;
  requiredSkill: string;
  rateAmount: number | null;
  rateExplicitZero?: boolean;
  currency: string;
  dailyCapacitySlots: number | null;
  visibility: Visibility;
}

export interface ProductSubmission {
  kind: 'product';
  sku: string;
  productName: string;
  variant: string;
  unit: string;
  specsAndConditions: string;
  priceAmount: number | null;
  currency: string;
  onHandQty: number | null;
  visibility: Visibility;
}

export interface CategoryRecordSubmission {
  kind: 'record';
  categorySlug: KnowledgeCategorySlug;
  title: string;
  summary: string;
  fields: Record<string, string>;
  visibility: Visibility;
  /** Per-field visibility (company info): e.g. a private owner phone stays internal. */
  fieldVisibility?: Record<string, Visibility>;
}

export type ManualPayload = ServiceSubmission | ProductSubmission | CategoryRecordSubmission;

export function manualCategory(payload: ManualPayload): KnowledgeCategorySlug {
  return payload.kind === 'record' ? payload.categorySlug : 'products-services';
}

function ev(fieldKey: string, raw: string, normalized: string | null, note = 'Entered in the form'): EvidenceDraft {
  return {
    locatorType: 'manual_field',
    fieldKey,
    rawValue: raw,
    rawType: 'string',
    displayValue: raw,
    normalizedValue: normalized,
    decisionNote: note,
  };
}

function textFact(fieldKey: string, raw: string | null | undefined, visibility?: Visibility, formField = fieldKey): FactDraft | null {
  const value = parseText(raw ?? '');
  if (value.state === 'blank') return null;
  return { fieldKey, type: 'text', value, visibility, evidence: ev(formField, raw ?? '', value.text) };
}

function amountValue(amount: number | null, explicitZero: boolean, currency: Currency | null, basis: BillingBasis | null): NormalizedValue {
  const v = amount === null ? parseText('unknown') : parseMoney(String(amount));
  if (amount === null) return { ...v, state: 'unknown', note: 'Not provided' };
  if (amount === 0 && !explicitZero) return { ...v, state: 'zero', numeric: '0', currency, basis };
  return { ...v, currency, basis, currencyExplicit: true };
}

function observation(kind: ObservationDraft['kind'], value: NormalizedValue, evidence: EvidenceDraft, extra: Partial<ObservationDraft> = {}): ObservationDraft {
  const isPrice = kind === 'price';
  return {
    kind,
    state: value.state === 'value' ? 'value' : value.state === 'zero' ? 'zero' : 'unknown',
    amount: isPrice ? value.numeric : null,
    currency: isPrice ? value.currency : null,
    quantity: isPrice ? null : value.numeric,
    unit: extra.unit ?? null,
    basis: isPrice ? value.basis : null,
    priceListScope: extra.priceListScope ?? null,
    location: extra.location ?? null,
    reservationsDeducted: extra.reservationsDeducted ?? null,
    validTo: null,
    evidence,
  };
}

const BASIS: Record<ServiceSubmission['billingBasis'], BillingBasis> = {
  hourly: 'hourly',
  per_visit: 'per_visit',
  fixed_milestone: 'fixed_project',
};

const PRIVATE_FIELD_RE = /^(private|internal|owner)/i;

const compact = <T>(items: Array<T | null>): T[] => items.filter((x): x is T => x !== null);

export function manualDrafts(payload: ManualPayload): EntityDraft[] {
  if (payload.kind === 'service') {
    const currency = parseCurrencyCode(payload.currency) ?? 'INR';
    const basis = BASIS[payload.billingBasis];
    const rate = amountValue(payload.rateAmount, Boolean(payload.rateExplicitZero), currency, basis);
    const rateEvidence = ev('rateAmount', payload.rateAmount === null ? '' : String(payload.rateAmount), rate.numeric, `Rate ${basis.replace('_', ' ')}`);
    const duration = parseDuration(`${payload.durationMinutes} min`);
    const capacity: NormalizedValue = payload.dailyCapacitySlots === null ? { ...parseText(''), state: 'unknown' } : { ...parseText(String(payload.dailyCapacitySlots)), numeric: String(payload.dailyCapacitySlots), state: payload.dailyCapacitySlots === 0 ? 'zero' : 'value' };
    const facts = compact<FactDraft>([
      textFact('service.code', payload.serviceCode, undefined, 'serviceCode'),
      textFact('service.name', payload.serviceName, undefined, 'serviceName'),
      textFact('service.scope', payload.scopeSummary, undefined, 'scopeSummary'),
      textFact('service.exclusions', payload.exclusions, undefined, 'exclusions'),
      { fieldKey: 'service.billing_basis', type: 'basis', value: { ...parseText(basis), basis }, evidence: ev('billingBasis', payload.billingBasis, basis) },
      { fieldKey: 'service.rate', type: 'money', value: rate, evidence: rateEvidence },
      { fieldKey: 'service.duration', type: 'duration', value: duration, evidence: ev('durationMinutes', String(payload.durationMinutes), duration.numeric) },
      { fieldKey: 'service.area', type: 'list', value: parseList(payload.serviceAreas), evidence: ev('serviceAreas', payload.serviceAreas, payload.serviceAreas) },
      textFact('service.skill', payload.requiredSkill, undefined, 'requiredSkill'),
    ]);
    const capEvidence = ev('dailyCapacitySlots', payload.dailyCapacitySlots === null ? '' : String(payload.dailyCapacitySlots), capacity.numeric);
    return [
      {
        kind: 'service_offering',
        key: payload.serviceCode.trim() || `name:${normalizeText(payload.serviceName)}`,
        parent: null,
        title: payload.serviceName.trim(),
        summary: payload.scopeSummary.trim(),
        catalogKind: 'service',
        language: detectLanguage(`${payload.serviceName} ${payload.scopeSummary}`),
        audience: 'all',
        attributes: { manual: true },
        facts,
        observations: [
          observation('price', rate, rateEvidence),
          observation('service_capacity', capacity, capEvidence, { unit: 'slots/day' }),
        ],
        aliases: compact([payload.serviceName, payload.serviceCode].map((a) => (a.trim() ? { alias: a.trim(), origin: 'source' as const, evidence: null } : null))),
        unitIds: [],
        primaryEvidence: ev('serviceCode', payload.serviceCode, payload.serviceCode, 'Service identity'),
      },
    ];
  }

  if (payload.kind === 'product') {
    const currency = parseCurrencyCode(payload.currency) ?? 'INR';
    const price = amountValue(payload.priceAmount, false, currency, 'per_unit');
    const priceEvidence = ev('priceAmount', payload.priceAmount === null ? '' : String(payload.priceAmount), price.numeric, 'Price per unit');
    const stock: NormalizedValue =
      payload.onHandQty === null
        ? { ...parseText(''), state: 'unknown' }
        : { ...parseText(String(payload.onHandQty)), numeric: String(payload.onHandQty), state: payload.onHandQty === 0 ? 'zero' : 'value', unit: payload.unit };
    const stockEvidence = ev('onHandQty', payload.onHandQty === null ? '' : String(payload.onHandQty), stock.numeric, 'On-hand (physical) stock');
    const familyTitle = payload.productName.trim();
    return [
      {
        kind: 'product_variant',
        key: payload.sku.trim(),
        parent: { kind: 'product_family', key: `fam:${normalizeText(familyTitle)}`, title: familyTitle, evidence: ev('productName', familyTitle, familyTitle, 'Product family') },
        title: [familyTitle, payload.variant.trim()].filter(Boolean).join(' — '),
        summary: payload.specsAndConditions.trim(),
        catalogKind: 'product',
        language: detectLanguage(`${payload.productName} ${payload.specsAndConditions}`),
        audience: 'all',
        attributes: { manual: true },
        facts: compact<FactDraft>([
          { fieldKey: 'product.sku', type: 'identifier', value: { ...parseText(payload.sku), text: payload.sku.trim() }, evidence: ev('sku', payload.sku, payload.sku.trim()) },
          textFact('product.name', payload.productName, undefined, 'productName'),
          textFact('product.variant', payload.variant, undefined, 'variant'),
          textFact('product.unit', payload.unit, undefined, 'unit'),
          textFact('details.specs', payload.specsAndConditions, undefined, 'specsAndConditions'),
          { fieldKey: 'price.dealer_net', type: 'money', value: price, evidence: priceEvidence },
          { fieldKey: 'stock.on_hand', type: 'quantity', value: stock, evidence: stockEvidence },
        ]),
        observations: [
          observation('price', price, priceEvidence),
          observation('stock_physical', stock, stockEvidence, { unit: payload.unit, reservationsDeducted: false }),
        ],
        aliases: compact([payload.productName, payload.sku].map((a) => (a.trim() ? { alias: a.trim(), origin: 'source' as const, evidence: null } : null))),
        unitIds: [],
        primaryEvidence: ev('sku', payload.sku, payload.sku.trim(), 'Product identity'),
      },
    ];
  }

  const { categorySlug, fields, title, summary } = payload;
  const visibilityOf = (key: string): Visibility | undefined =>
    payload.fieldVisibility?.[key] ?? (PRIVATE_FIELD_RE.test(key) ? 'internal_only' : undefined);
  const facts: FactDraft[] = [];
  const base = {
    parent: null,
    title: title.trim().slice(0, 300),
    summary: summary.trim(),
    catalogKind: null,
    language: detectLanguage(`${title} ${summary} ${Object.values(fields).join(' ')}`),
    audience: 'all',
    observations: [],
    aliases: [] as EntityDraft['aliases'],
    unitIds: [],
    primaryEvidence: ev('title', title, title.trim(), 'Entry title'),
  };

  switch (categorySlug) {
    case 'company-info': {
      for (const [key, raw] of Object.entries(fields)) {
        const fact = textFact(`company.${key}`, raw, visibilityOf(key), key);
        if (fact) facts.push(fact);
      }
      return [{ ...base, kind: 'company_profile', key: 'company', attributes: { manual: true }, facts }];
    }
    case 'coupons-offers': {
      const code = (fields.couponCode ?? '').trim();
      const discountRaw = fields.discount ?? '';
      const discount = /%/.test(discountRaw) ? parsePercent(discountRaw) : parseMoney(discountRaw);
      facts.push(
        ...compact<FactDraft>([
          code ? { fieldKey: 'offer.code', type: 'identifier', value: { ...parseText(code), text: code }, evidence: ev('couponCode', code, code) } : null,
          textFact('offer.title', title, undefined, 'title'),
          discountRaw ? { fieldKey: 'offer.discount_value', type: discount.unit === '%' ? 'percent' : 'money', value: discount, evidence: ev('discount', discountRaw, discount.numeric) } : null,
          textFact('offer.stacking', fields.stackability, undefined, 'stackability'),
          textFact('offer.eligibility', summary, undefined, 'summary'),
          fields.effectiveFrom ? { fieldKey: 'offer.valid_from', type: 'date', value: parseDate(fields.effectiveFrom), evidence: ev('effectiveFrom', fields.effectiveFrom, fields.effectiveFrom) } : null,
          fields.effectiveTo ? { fieldKey: 'offer.valid_until', type: 'date', value: parseDate(fields.effectiveTo), evidence: ev('effectiveTo', fields.effectiveTo, fields.effectiveTo) } : null,
        ]),
      );
      return [{ ...base, kind: 'offer', key: code || `title:${normalizeText(title)}`, attributes: { manual: true }, facts, aliases: code ? [{ alias: code, origin: 'source', evidence: null }] : [] }];
    }
    case 'faqs-playbooks': {
      const question = (fields.question ?? title).trim();
      const answer = (fields.answer ?? summary).trim();
      facts.push(
        ...compact<FactDraft>([
          textFact('faq.question', question, undefined, 'question'),
          textFact('faq.answer', answer, undefined, 'answer'),
          textFact('faq.governing_ref', fields.linkedPolicy, undefined, 'linkedPolicy'),
        ]),
      );
      const aliases = (fields.aliases ?? '').split(/[,;\n]/).map((a) => a.trim()).filter(Boolean);
      return [
        {
          ...base,
          kind: 'faq',
          key: `q:${hashKey(question)}`,
          title: question,
          summary: answer,
          language: detectLanguage(`${question} ${answer}`),
          attributes: { manual: true, governingRef: fields.linkedPolicy ?? null },
          facts,
          aliases: aliases.map((alias) => ({ alias, origin: 'source' as const, evidence: null })),
        },
      ];
    }
    case 'brand-collateral': {
      const body = fields.templateBody ?? summary;
      facts.push(...compact<FactDraft>([textFact('brand.text', body, undefined, 'templateBody')]));
      const samples = body.match(/(₹|rs\.?|inr|\$|usd|€|eur)\s?\d[\d,]*(\.\d+)?/gi) ?? [];
      return [
        {
          ...base,
          kind: 'brand_block',
          key: `block:${hashKey(title)}`,
          attributes: {
            manual: true,
            placeholders: [...new Set(body.match(/\{\{\s*[\w.]+\s*\}\}/g) ?? [])],
            samplePrices: samples,
            ...(samples.length ? { samplePriceNote: 'Sample amounts in this template carry no pricing authority.' } : {}),
            channel: /email/i.test(title) ? 'email' : /quote|proposal/i.test(title) ? 'quote' : /whatsapp/i.test(title) ? 'whatsapp' : 'general',
          },
          facts,
        },
      ];
    }
    case 'policies-sla':
    default: {
      facts.push(...compact<FactDraft>([textFact('clause.text', summary, undefined, 'summary')]));
      for (const [key, raw] of Object.entries(fields)) {
        if (key === 'effectiveFrom' || key === 'effectiveTo') continue;
        const fact = textFact(`clause.${key}`, raw, visibilityOf(key), key);
        if (fact) facts.push(fact);
      }
      return [
        {
          ...base,
          kind: categorySlug === 'policies-sla' ? 'policy_clause' : 'reference_passage',
          key: `clause:${hashKey(title)}`,
          attributes: {
            manual: true,
            headingPath: [title.trim()],
            executable: false,
            effectiveFrom: fields.effectiveFrom ?? null,
            effectiveTo: fields.effectiveTo ?? null,
          },
          facts,
        },
      ];
    }
  }
}
