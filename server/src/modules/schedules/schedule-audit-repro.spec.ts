import { describe, expect, it } from 'vitest';
import { RequestParserService } from '../conversations/services/request-parser.service.js';
import type { AiService } from '../../infrastructure/ai/ai.service.js';
import { extractNormalizedDates } from '../rfq/rfq-document-intelligence.js';

const mockAi = { provider: 'disabled' } as unknown as AiService;

describe('Scheduling Audit Reproductions (Phase 1 Baseline)', () => {
  const parser = new RequestParserService(mockAi);

  it('routes Hinglish meeting creation with reminder to scheduling (not catalog_browse)', async () => {
    const res = await parser.parseTurn(
      'Kal 3:30 PM Rishi ke saath 30 min ki meeting schedule karo, 15 min pehle remind karna.',
      [],
      {},
    );
    expect(res.task).toBe('schedule_action');
    expect(res.requirements.some((r) => r.intent === 'schedule_create')).toBe(true);
    expect(res.requirements.every((r) => r.queryMode === 'no_retrieval')).toBe(true);
  });

  it('routes "Remind me to call accounts in 30 minutes." to schedule_create (not measure_filter)', async () => {
    const res = await parser.parseTurn('Remind me to call accounts in 30 minutes.', [], {});
    expect(res.task).toBe('schedule_action');
    expect(res.requirements[0]?.intent).toBe('schedule_create');
    expect(res.requirements[0]?.hardPredicates).toHaveLength(0);
  });

  it('routes meeting cancellation to schedule_cancel (not support_qa)', async () => {
    const res = await parser.parseTurn("Cancel tomorrow's meeting with Rishi.", [], {});
    expect(res.task).toBe('schedule_action');
    expect(res.requirements.some((r) => r.intent === 'schedule_cancel')).toBe(true);
  });

  it('routes attached PO deadline scheduling request to schedule_document_extract (not blanket rfq_attachment)', async () => {
    const res = await parser.parseTurn(
      'Schedule the exact dispatch deadline in this PO',
      ['11111111-1111-4111-8111-111111111111'],
      {},
    );
    expect(res.task).toBe('schedule_action');
    expect(res.requirements.some((r) => r.intent === 'schedule_document_extract')).toBe(true);
    expect(res.requirements.some((r) => r.intent === 'rfq_attachment')).toBe(false);
  });

  it('splits mixed quote + independent reminder while preserving SKU-123 and quantity 2', async () => {
    const res = await parser.parseTurn(
      'Create a quote for SKU-123, 2 units, and remind me at 4 PM tomorrow to follow up.',
      [],
      {},
    );
    expect(res.task).toBe('schedule_mixed');
    const quoteReq = res.requirements.find((r) => r.intent === 'quote_workflow');
    const remReq = res.requirements.find((r) => r.intent === 'schedule_create');
    expect(quoteReq).toBeDefined();
    expect(quoteReq?.quantity).toBe('2');
    expect(quoteReq?.entityRefs.some((e) => e.raw.toUpperCase() === 'SKU-123')).toBe(true);
    expect(remReq).toBeDefined();
  });

  it('keeps email composition, greetings, negations, and policy Q&A free of schedule writes', async () => {
    const emailRes = await parser.parseTurn('Write a polite email proposing a meeting on Friday.', [], {});
    expect(emailRes.task).toBe('compose_email');
    expect(emailRes.requirements.some((r) => r.intent.startsWith('schedule_'))).toBe(false);

    const greetRes = await parser.parseTurn('Hello', [], {});
    expect(greetRes.task).toBe('greeting');

    const negRes = await parser.parseTurn("don't schedule anything", [], {});
    expect(negRes.requirements.some((r) => r.intent === 'schedule_create')).toBe(false);

    const softRes = await parser.parseTurn('we might meet sometime', [], {});
    expect(softRes.requirements.some((r) => r.intent === 'schedule_create')).toBe(false);

    const policyRes = await parser.parseTurn('what is your delivery policy?', [], {});
    expect(policyRes.task).toBe('support_qa');
  });

  it('rejects impossible calendar date 31/02/2027 in extractNormalizedDates', () => {
    const res = extractNormalizedDates('PO Date: 20/12/2026 | Dispatch Date: 31/02/2027 | Delivery: 25/12/2026');
    expect(res.isoDates).toContain('2026-12-20');
    expect(res.isoDates).toContain('2026-12-25');
    expect(res.isoDates).not.toContain('2027-02-31');
  });
});
