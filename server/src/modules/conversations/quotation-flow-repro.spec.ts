/**
 * Baseline reproductions & regression suite for the chat-to-quotation repair
 * specification (Sections 2–10).
 *
 * Step 1: Run against the unmodified codebase to reproduce every documented
 * defect before applying fixes, then keep green as permanent regression gates.
 */
import { describe, expect, it } from 'vitest';
import { RequestParserService } from './services/request-parser.service.js';
import { validateRenderedAnswer } from './services/answer-renderer.service.js';
import { inferOfferingRole } from '../knowledge/services/knowledge-capability.service.js';
import { computeCommercialTotals } from '../pricing/dto/pricing.contracts.js';
import { renderDraftQuoteHtml } from '../quotations/renderers/draft-quote-pdf.renderer.js';
import type { AiService } from '../../infrastructure/ai/ai.service.js';
import type { Claim, ThreadMemoryState } from './dto/conversation.contracts.js';

const mockAi = { provider: 'disabled' } as unknown as AiService;

const SIX_LINE_INPUT =
  'Proceed further with these quantities: DQMG0019 — Qty: 3, DSCN0012 — Qty: 6, DQMG0031 — Qty: 5, DQMG0039 — Qty: 6, DQMG0046 — Qty: 4, DQMG0040 — Qty: 6.';

describe('Section 2 Defect Reproductions & Regression Gates', () => {
  const parser = new RequestParserService(mockAi);

  it('D1 (Lost rows): preserves all 6 SKU-quantity pairs in the exact historical continuation input', async () => {
    const parsed = await parser.parseTurn(SIX_LINE_INPUT, [], {});
    const bound = parsed.requirements
      .filter((r) => r.entityRefs.some((e) => e.kind === 'sku_or_code'))
      .map((r) => ({
        sku: r.entityRefs.find((e) => e.kind === 'sku_or_code')?.raw,
        qty: r.quantity,
      }));

    expect(bound).toEqual([
      { sku: 'DQMG0019', qty: '3' },
      { sku: 'DSCN0012', qty: '6' },
      { sku: 'DQMG0031', qty: '5' },
      { sku: 'DQMG0039', qty: '6' },
      { sku: 'DQMG0046', qty: '4' },
      { sku: 'DQMG0040', qty: '6' },
    ]);
  });

  it('D2 (Lost context): routes workflow meta-questions, misspelled quotation intents, and follow-up pagination before generic discovery', async () => {
    const memory: ThreadMemoryState = {
      activeResultSessionId: '00000000-0000-4000-8000-000000000011',
      displayedLists: [
        {
          turnId: '00000000-0000-4000-8000-000000000012',
          label: 'hand dryer',
          items: [
            {
              ordinal: 1,
              entityId: '00000000-0000-4000-8000-000000000101',
              code: 'DAHD0054',
              title: 'Dolphy High Speed Hand Dryer',
              priceAmount: '53690',
              currency: 'INR',
              basis: 'per_unit',
              turnId: '00000000-0000-4000-8000-000000000012',
            },
          ],
        },
      ],
    };

    const meta = await parser.parseTurn('which stock quantity you want?', [], memory);
    expect(meta.requirements[0]?.intent).toBe('workflow_clarify');
    expect(meta.requirements[0]?.queryMode).toBe('no_retrieval');

    const misspelledQuote = await parser.parseTurn('can you create qoutation?', [], memory);
    expect(misspelledQuote.requirements[0]?.intent).toBe('quote_workflow');

    const correctQuote = await parser.parseTurn('can you create quotation?', [], memory);
    expect(correctQuote.requirements[0]?.intent).toBe('quote_workflow');

    const hinglishQuote = await parser.parseTurn('quote banao', [], memory);
    expect(hinglishQuote.requirements[0]?.intent).toBe('quote_workflow');

    const anotherDryer = await parser.parseTurn('is there any another hand dryer available?', [], memory);
    expect(['pagination_next', 'category_followup']).toContain(anotherDryer.requirements[0]?.intent);
  });

  it('D3 (Validator SKU typo & unsupported superlative): rejects DCSN0012 for DSCN0012 and unproven lowest-priced superlative', () => {
    const evId = '11111111-1111-4111-8111-111111111111';
    const claim: Claim = {
      requirementId: 'req-1',
      subjectId: '22222222-2222-4222-8222-222222222222',
      subjectCode: 'DSCN0012',
      subjectTitle: 'Quick Mount Aluminum Material',
      field: 'price',
      typedValue: '₹950',
      unit: 'per_unit',
      currency: 'INR',
      basis: 'per_unit',
      verdict: 'supported',
      evidenceRefs: [
        {
          evidenceId: evId,
          sourceId: null,
          sourceVersionId: null,
          entityId: '22222222-2222-4222-8222-222222222222',
          factId: null,
          locator: null,
          observedAt: null,
          visibility: 'buyer_facing',
        },
      ],
    };

    const typoCheck = validateRenderedAnswer(
      `DCSN0012 is priced at ₹950 [ev:${evId}].`,
      new Set([evId]),
      'buyer',
      [claim],
      [],
    );
    expect(typoCheck.valid).toBe(false);

    const superlativeCheck = validateRenderedAnswer(
      `DSCN0012 is the lowest-priced option in our entire catalog at ₹950 [ev:${evId}].`,
      new Set([evId]),
      'buyer',
      [claim],
      [],
    );
    expect(superlativeCheck.valid).toBe(false);
  });

  it('D4 (Role classification): generic product_variant without explicit role must not blindly prove complete_equipment', () => {
    const role = inferOfferingRole('product_variant', 'DAHD0032 Component Unit');
    expect(role).not.toBe('complete_equipment');
  });

  it('D5 (Tax mismatch & double-discount in PDF): 2 x ₹100, 10% discount, 18% exclusive tax renders confirmed ₹32.40 tax and ₹212.40 total', () => {
    const totals = computeCommercialTotals(
      [
        {
          lineId: 'line-1',
          quantity: '2',
          unitPrice: '100',
          currency: 'INR',
          discountPct: '10',
          excluded: false,
        },
      ],
      {
        configured: true,
        taxLabel: 'GST 18%',
        defaultRate: '0.18',
        taxInclusive: false,
      },
    );

    expect(totals.subtotal).toBe('180.00');
    expect(totals.discountTotal).toBe('20.00');
    expect(totals.taxConfirmed).toBe(true);
    expect(totals.taxAmount).toBe('32.40');
    expect(totals.grandTotal).toBe('212.40');

    const html = renderDraftQuoteHtml({
      workspaceName: 'Test Workspace',
      draftCode: 'Q-2026-0001',
      versionNumber: 1,
      createdAt: '2026-12-13T00:00:00.000Z',
      buyerName: 'Acme Corp',
      effectiveAudience: 'buyer',
      currency: 'INR',
      approvalStatus: 'not_required',
      snapshotDigest: 'abcdef1234567890abcdef1234567890',
      terms: { validityDays: 15 },
      includedLines: [
        {
          ordinal: 1,
          itemCode: 'ITEM-001',
          itemTitle: 'Test Item',
          requirementText: 'Test Item x 2',
          quotedQuantity: '2',
          unit: 'unit',
          billingBasis: 'per unit',
          unitPrice: '100.00',
          discountPct: '10',
          lineSubtotal: '180.00',
          stockStatus: 'verified_sufficient',
          priceEvidenceId: null,
        },
      ],
      excludedLines: [],
      totals: totals as unknown as Parameters<typeof renderDraftQuoteHtml>[0]['totals'],
    });

    expect(html).not.toContain('Tax unconfirmed');
    expect(html).toContain('32.40');
    expect(html).toContain('212.40');
  });
});
