/**
 * Unit tests for generalized measure registry, Indian number parsing,
 * multilingual request parsing / follow-up memory, grounded answer
 * post-generation validation, CSV formula injection protection, and
 * WhatsApp/Email channel helpers.
 */
import { describe, expect, it } from 'vitest';
import { toJSONSchema, z } from 'zod';
import { normalizeOpenAiStrictSchema } from '../../infrastructure/ai/ai.service.js';
import {
  BUILTIN_MEASURES,
  convertUnit,
  evaluateMeasureFact,
  parseIndianNumberExpression,
} from '../knowledge/domain/measure-registry.js';
import { sanitizeCsvCell } from '../rfq/services/rfq.service.js';
import { formatEmailBuyerDraft, formatWhatsAppBuyerDraft, stripQuotedEmailReply } from './channels/channel-adapter.js';
import { validateRenderedAnswer } from './services/answer-renderer.service.js';
import {
  detectLanguage,
  extractDocumentRefs,
  extractMeasurePredicates,
  extractPriceCeiling,
  extractPriceRange,
  extractSkuRefs,
  RequestParserService,
  splitIntoClauses,
} from './services/request-parser.service.js';

describe('Generalized measure registry & Indian numbers', () => {
  it('parses Indian number formats accurately with exact decimals', () => {
    expect(parseIndianNumberExpression('1,00,000')).toBe('100000');
    expect(parseIndianNumberExpression('1 lakh')).toBe('100000');
    expect(parseIndianNumberExpression('10 hazaar')).toBe('10000');
    expect(parseIndianNumberExpression('das hazaar')).toBe('10000');
    expect(parseIndianNumberExpression('dedh lakh')).toBe('150000');
    expect(parseIndianNumberExpression('₹2,50,000')).toBe('250000');
    expect(parseIndianNumberExpression('50k')).toBe('50000');
  });

  it('converts compatible units deterministically', () => {
    expect(convertUnit('1.2', 'metre', 'length')?.value.toString()).toBe('1200');
    expect(convertUnit('4', 'ft', 'length')?.value.toFixed(1)).toBe('1219.2');
    expect(convertUnit('5', 'ghante', 'duration')?.value.toString()).toBe('300');
    expect(convertUnit('5', 'kg', 'duration')).toBeNull();
  });

  it('distinguishes verified guarantees from up_to, typical, not_continuous, and different_measure', () => {
    const def = BUILTIN_MEASURES.continuous_airborne_duration;
    const pred = {
      measureKey: 'continuous_airborne_duration',
      operator: '>=' as const,
      value: 5,
      unit: 'hours',
      requiresContinuous: true,
    };

    const baseFact = {
      entityId: 'e-1',
      code: 'DRONE-1',
      title: 'Test Unit',
      fieldKey: 'flight_endurance',
      valueState: 'value',
      valueNumeric: '320',
      rangeMin: null,
      rangeMax: null,
      unit: 'min',
      conditions: {},
      evidenceId: 'ev-1',
      raw: 'minimum 320 min',
      header: ['Flight Endurance'],
    };

    expect(evaluateMeasureFact({ ...baseFact, qualifier: 'min' }, pred, def).verdict).toBe('verified');
    expect(evaluateMeasureFact({ ...baseFact, qualifier: 'up_to', valueNumeric: '360', raw: 'up to 6 hours' }, pred, def).verdict).toBe('upper_bound_only');
    expect(evaluateMeasureFact({ ...baseFact, qualifier: 'typical', valueNumeric: '320', raw: 'typical 5.3h' }, pred, def).verdict).toBe('typical_only');
    expect(
      evaluateMeasureFact(
        { ...baseFact, qualifier: 'exact', valueNumeric: '360', raw: '6 hours total with spare battery swap' },
        pred,
        def,
      ).verdict,
    ).toBe('not_continuous');
    expect(
      evaluateMeasureFact(
        { ...baseFact, fieldKey: 'controller_battery_life', qualifier: 'exact', valueNumeric: '400', raw: '400 min' },
        pred,
        def,
      ).verdict,
    ).toBe('different_measure');
  });
});

describe('Multilingual request parser & follow-up memory', () => {
  const parser = new RequestParserService({ provider: 'mock' } as never);

  it('preserves leading zeros, Unicode hyphens, suffixes, and separates PO/invoice refs from SKUs', () => {
    const text = 'Check price of 00412 and AV–FCT—310-PRO for PO-2026-104 and INV-9981';
    const skus = extractSkuRefs(text);
    const docs = extractDocumentRefs(text);
    expect(skus).toContain('00412');
    expect(skus).toContain('AV-FCT-310-PRO');
    expect(skus.some((s) => /PO-2026|INV-9981/i.test(s))).toBe(false);
    expect(docs.has('po-2026-104')).toBe(true);
    expect(docs.has('inv-9981')).toBe(true);
  });

  it('extracts Hinglish price ceilings, ranges, and physical measures', () => {
    expect(detectLanguage('dukaan ke darwaze se makkhi rokni hai, 1.2 metre, das hazaar ke andar')).toBe('hinglish');
    expect(extractPriceCeiling('das hazaar ke andar chahiye')?.amount).toBe('10000');
    expect(extractPriceRange('₹2,000 se ₹5,000 ke beech kaun si services hain?')).toEqual({
      min: '2000',
      max: '5000',
      currency: 'INR',
    });
    const measures = extractMeasurePredicates('1.2 metre opening aur 5 ghante non-stop');
    expect(measures.some((m) => m.field === 'opening_width' && m.value === '1.2')).toBe(true);
    expect(measures.some((m) => m.field === 'operating_duration' && m.value === '5' && m.requiresContinuous)).toBe(true);
  });

  it('splits multi-clause requests without dropping any clause', () => {
    const clauses = splitIntoClauses('What is the price of SKU-101 and what is the return policy?');
    expect(clauses.length).toBe(2);
    expect(clauses[0].text).toContain('SKU-101');
    expect(clauses[1].text.toLowerCase()).toContain('return policy');
  });

  it('routes pure acknowledgments to no-retrieval fast path', async () => {
    const res = await parser.parseTurn('Dhanyavaad, got it!', [], {});
    expect(res.requirements).toHaveLength(1);
    expect(res.requirements[0].queryMode).toBe('no_retrieval');
    expect(res.requirements[0].intent).toBe('acknowledgment');
  });

  it('resolves follow-up ordinal ("second wala"), "same quantity", "aur sasta", and "iske alawa"', async () => {
    const memory = {
      displayedLists: [
        {
          turnId: 'turn-1',
          label: 'Initial options',
          items: [
            { ordinal: 1, entityId: 'ent-1', code: 'AC-90', title: 'Air Curtain 900mm', priceAmount: '7500', currency: 'INR', turnId: 'turn-1' },
            { ordinal: 2, entityId: 'ent-2', code: 'AC-120', title: 'Air Curtain 1200mm', priceAmount: '9200', currency: 'INR', turnId: 'turn-1' },
          ],
        },
      ],
      selectedEntityId: 'ent-2',
      selectedCode: 'AC-120',
      selectedTitle: 'Air Curtain 1200mm',
      activeConstraints: { quantity: '25', priceCeiling: '10000', currency: 'INR', exclusions: [] },
    };

    const followUp = await parser.parseTurn('second wala price batao with same quantity', [], memory);
    expect(followUp.requirements[0].entityRefs.some((r) => r.resolvedEntityId === 'ent-2')).toBe(true);
    expect(followUp.requirements[0].quantity).toBe('25');

    const cheaper = await parser.parseTurn('iske alawa aur sasta dikhao', [], memory);
    expect(cheaper.requirements[0].exclusions).toContain('ent-2');
    expect(cheaper.requirements[0].hardPredicates.some((p) => p.kind === 'price_ceiling' && p.operator === '<' && p.value === '9200')).toBe(true);
  });
});

describe('Grounded answer post-generation validation', () => {
  const validId = '11111111-1111-4111-8111-111111111111';
  const rogueId = '99999999-9999-4999-8999-999999999999';

  it('rejects fabricated citations and forbidden action-completion claims', () => {
    const allowed = new Set([validId]);
    expect(validateRenderedAnswer(`Verified price ₹8,400 [ev:${validId}]`, allowed, 'buyer', [], []).valid).toBe(true);
    expect(validateRenderedAnswer(`Verified price ₹8,400 [ev:${rogueId}]`, allowed, 'buyer', [], []).valid).toBe(false);
    expect(validateRenderedAnswer('Your order has been placed and stock has been reserved.', allowed, 'buyer', [], []).valid).toBe(false);
  });

  it('blocks internal-only evidence from buyer answers', () => {
    const check = validateRenderedAnswer(
      `Margin note [ev:${validId}]`,
      new Set([validId]),
      'buyer',
      [
        {
          requirementId: 'req-1',
          subjectId: 'e1',
          subjectCode: 'SKU-1',
          subjectTitle: 'Item 1',
          field: 'internal_margin',
          typedValue: '40%',
          unit: '%',
          verdict: 'supported',
          evidenceRefs: [
            {
              evidenceId: validId,
              sourceId: null,
              sourceVersionId: null,
              entityId: 'e1',
              factId: null,
              locator: null,
              observedAt: null,
              visibility: 'internal_only',
            },
          ],
        },
      ],
      [],
    );
    expect(check.valid).toBe(false);
  });
});

describe('RFQ CSV formula sanitization & Channel email/WhatsApp helpers', () => {
  it('neutralizes spreadsheet formula injection triggers', () => {
    expect(sanitizeCsvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvCell('SKU-101')).toBe('SKU-101');
  });

  it('strips quoted email history so stale prices do not pollute current request', () => {
    const rawEmail = [
      'Please quote 15 units of AC-120.',
      '',
      'On Mon, Dec 7, 2026 at 10:00 AM Buyer <buyer@example.com> wrote:',
      '> Earlier you offered AC-120 at ₹4,000.',
      '> Please send invoice.',
    ].join('\n');
    expect(stripQuotedEmailReply(rawEmail)).toBe('Please quote 15 units of AC-120.');
  });

  it('formats WhatsApp and Email buyer drafts without raw internal tags', () => {
    const wa = formatWhatsAppBuyerDraft('**Verified**: ₹8,400 [ev:11111111-1111-4111-8111-111111111111]');
    expect(wa).not.toContain('[ev:');
    expect(wa).toContain('*Verified*');

    const em = formatEmailBuyerDraft('RFQ #42', 'Price: ₹8,400 [ev:11111111-1111-4111-8111-111111111111]');
    expect(em.subject).toBe('Re: RFQ #42');
    expect(em.body).not.toContain('[ev:');
  });
});

describe('OpenAI strict JSON schema normalization & direct vs indirect query intent', () => {
  it('enforces required on every property and additionalProperties: false recursively', () => {
    const schema = z.object({
      requirements: z.array(
        z.object({
          rawText: z.string(),
          categoryHint: z.enum(['products-services', 'policies-sla']).nullable().optional(),
          tags: z.array(z.string()).default([]),
        }),
      ),
    });
    const normalized = normalizeOpenAiStrictSchema(toJSONSchema(schema)) as {
      required: string[];
      additionalProperties: boolean;
      properties: {
        requirements: {
          items: {
            required: string[];
            additionalProperties: boolean;
          };
        };
      };
    };
    expect(normalized.additionalProperties).toBe(false);
    expect(normalized.required).toEqual(['requirements']);
    expect(normalized.properties.requirements.items.additionalProperties).toBe(false);
    expect(normalized.properties.requirements.items.required).toEqual(['rawText', 'categoryHint', 'tags']);
  });

  it('distinguishes direct product lookup from indirect need/problem capability discovery', async () => {
    const parser = new RequestParserService({ provider: 'mock' } as never);
    const direct = await parser.parseTurn('i want shoap despenser', [], {});
    expect(direct.requirements[0].intent).toBe('general_lookup');

    const indirect = await parser.parseTurn('dukaan ke darwaze se makkhi aur dhool rokni hai', [], {});
    expect(indirect.requirements[0].intent).toBe('capability_discovery');
  });
});
