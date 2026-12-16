import { describe, expect, it, vi } from 'vitest';
import {
  extractNormalizedDates,
  extractRfqDocumentIntelligence,
} from './rfq-document-intelligence.js';
import {
  evaluateCommercialSearch,
  parseCommercialSearchQuery,
  type CommercialSearchDocument,
} from '../conversations/commercial-file-search.js';
import { RfqService } from './services/rfq.service.js';
import { QuotationsService } from '../quotations/services/quotations.service.js';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';

describe('RFQ document intelligence extraction', () => {
  it('extracts client name, GSTIN, email, normalized dates, reference code, keywords, and summary', () => {
    const intel = extractRfqDocumentIntelligence({
      fileName: 'apex-infra-tender.pdf',
      format: 'pdf',
      rawPassages: [
        'REQUEST FOR QUOTATION',
        'Enquiry No: ENQ-2026-091',
        'Date: 07-12-2026',
        'Client: Apex Infrastructure Pvt Ltd',
        'GSTIN: 27AABCA1234F1Z5',
        'Email: procurement@apexinfra.in',
        'Delivery Address: Chakan MIDC Phase II, Pune, Maharashtra 411001',
        'Scope: Supply of motorized butterfly valves and stainless flanges',
      ],
      lines: [
        {
          extractedCode: 'VLV-BF-150',
          extractedDescription: '150mm Motorized Butterfly Valve SS316',
          rawText: 'VLV-BF-150 | 150mm Motorized Butterfly Valve SS316 | Qty 12 Nos',
        },
        {
          extractedCode: 'FLG-SS-150',
          extractedDescription: 'Slip-On Stainless Flange 150mm',
          rawText: 'FLG-SS-150 | Slip-On Stainless Flange 150mm | Qty 24 Nos',
        },
      ],
    });

    expect(intel.clientNames.some((c) => c.toLowerCase().includes('apex infrastructure'))).toBe(true);
    expect(intel.gstins).toContain('27AABCA1234F1Z5');
    expect(intel.emails).toContain('procurement@apexinfra.in');
    expect(intel.documentDates).toContain('2026-12-07');
    expect(intel.documentDateLabels).toContain('7 Dec 2026');
    expect(intel.referenceNumbers).toContain('ENQ-2026-091');
    expect(intel.itemCodes).toEqual(expect.arrayContaining(['VLV-BF-150', 'FLG-SS-150']));
    expect(intel.shortSummary).toContain('Apex Infrastructure');
    expect(intel.shortSummary).toContain('27AABCA1234F1Z5');
    expect(intel.keywords.length).toBeGreaterThan(2);
  });

  it('normalizes multiple Indian and ISO date formats consistently', () => {
    const res = extractNormalizedDates('Dated 7 December 2026 and follow up on 15/12/2026 or 2026-12-20');
    expect(res.isoDates).toEqual(expect.arrayContaining(['2026-12-07', '2026-12-15', '2026-12-20']));
    expect(res.labels).toContain('7 Dec 2026');
  });
});

describe('Commercial multi-signal precision search', () => {
  const apexDoc: CommercialSearchDocument = {
    id: '11111111-1111-4111-8111-111111111111',
    threadId: 'aaaa1111-2222-4333-8444-555566667777',
    threadTitle: 'Apex Chakan Valve Tender',
    rfqJobId: '11111111-1111-4111-8111-111111111111',
    fileNames: ['apex-infra-tender.pdf'],
    clientNames: ['Apex Infrastructure Pvt Ltd'],
    emails: ['procurement@apexinfra.in'],
    gstins: ['27AABCA1234F1Z5'],
    taxIds: ['27AABCA1234F1Z5'],
    referenceNumbers: ['ENQ-2026-091'],
    dates: ['2026-12-07', '7 Dec 2026'],
    locations: ['Pune, Maharashtra 411001'],
    itemCodes: ['VLV-BF-150', 'FLG-SS-150'],
    itemTitles: ['150mm Motorized Butterfly Valve SS316'],
    keywords: ['butterfly', 'valves', 'stainless', 'chakan'],
    shortSummary: 'Client: Apex Infrastructure Pvt Ltd · GSTIN 27AABCA1234F1Z5 · 2 lines',
    linkedQuoteCodes: ['QT-2026-0042'],
  };

  const zenithDoc: CommercialSearchDocument = {
    id: '22222222-2222-4222-8222-222222222222',
    threadId: 'bbbb2222-3333-4444-8555-666677778888',
    threadTitle: 'Zenith Hospital Dryer Order',
    rfqJobId: '22222222-2222-4222-8222-222222222222',
    fileNames: ['zenith-hospital.xlsx'],
    clientNames: ['Zenith Care Hospital'],
    emails: ['buyer@zenithhospital.org'],
    gstins: ['24AAACZ9876K1Z1'],
    taxIds: ['24AAACZ9876K1Z1'],
    referenceNumbers: ['PO-ZEN-44'],
    dates: ['2026-11-19', '19 Nov 2026'],
    locations: ['Ahmedabad, Gujarat'],
    itemCodes: ['DLP-HD-900'],
    itemTitles: ['High Speed Jet Hand Dryer'],
    keywords: ['hospital', 'dryer', 'ahmedabad'],
    shortSummary: 'Client: Zenith Care Hospital · GSTIN 24AAACZ9876K1Z1 · dryer requirement',
    linkedQuoteCodes: [],
  };

  it('enforces exact GSTIN matching without false positives', () => {
    const q = parseCommercialSearchQuery('27AABCA1234F1Z5');
    expect(q.strictGstins).toEqual(['27AABCA1234F1Z5']);

    const apexHit = evaluateCommercialSearch(q, apexDoc);
    const zenithHit = evaluateCommercialSearch(q, zenithDoc);

    expect(apexHit.matched).toBe(true);
    expect(apexHit.matchReasons.some((r) => r.includes('GSTIN'))).toBe(true);
    expect(zenithHit.matched).toBe(false);
  });

  it('supports prefixed exact field queries across GSTIN, email, date, thread ID, and client', () => {
    expect(evaluateCommercialSearch(parseCommercialSearchQuery('gstin:24AAACZ9876K1Z1'), zenithDoc).matched).toBe(true);
    expect(evaluateCommercialSearch(parseCommercialSearchQuery('gstin:24AAACZ9876K1Z1'), apexDoc).matched).toBe(false);

    expect(evaluateCommercialSearch(parseCommercialSearchQuery('email:procurement@apexinfra.in'), apexDoc).matched).toBe(true);
    expect(evaluateCommercialSearch(parseCommercialSearchQuery('email:procurement@apexinfra.in'), zenithDoc).matched).toBe(false);

    expect(evaluateCommercialSearch(parseCommercialSearchQuery('thread:aaaa1111'), apexDoc).matched).toBe(true);
    expect(evaluateCommercialSearch(parseCommercialSearchQuery('thread:aaaa1111'), zenithDoc).matched).toBe(false);
  });

  it('matches normalized date queries across DD-MM-YYYY and ISO formats accurately', () => {
    const dmyHitApex = evaluateCommercialSearch(parseCommercialSearchQuery('07-12-2026'), apexDoc);
    const dmyHitZenith = evaluateCommercialSearch(parseCommercialSearchQuery('07-12-2026'), zenithDoc);

    expect(dmyHitApex.matched).toBe(true);
    expect(dmyHitApex.matchReasons.some((r) => r.includes('2026-12-07'))).toBe(true);
    expect(dmyHitZenith.matched).toBe(false);
  });

  it('requires all conjunctive tokens to match so mixed queries do not return wrong docs', () => {
    const mixed = parseCommercialSearchQuery('Apex dryer');
    expect(evaluateCommercialSearch(mixed, apexDoc).matched).toBe(false);
    expect(evaluateCommercialSearch(mixed, zenithDoc).matched).toBe(false);

    const exactClientAndSku = parseCommercialSearchQuery('Zenith DLP-HD-900');
    expect(evaluateCommercialSearch(exactClientAndSku, zenithDoc).matched).toBe(true);
    expect(evaluateCommercialSearch(exactClientAndSku, apexDoc).matched).toBe(false);
  });

  it('finds a draft quotation via linked RFQ filename or quote code cleanly', () => {
    const draftDoc: CommercialSearchDocument = {
      id: '33333333-3333-4333-8333-333333333333',
      threadId: apexDoc.threadId,
      threadTitle: apexDoc.threadTitle,
      rfqJobId: apexDoc.rfqJobId,
      draftCodes: ['QT-2026-0042'],
      clientNames: ['Apex Infrastructure Pvt Ltd'],
      gstins: ['27AABCA1234F1Z5'],
      taxIds: ['27AABCA1234F1Z5'],
      linkedRfqNames: ['apex-infra-tender.pdf'],
      itemCodes: ['VLV-BF-150'],
      dates: ['2026-12-08'],
    };

    const byRfqName = evaluateCommercialSearch(parseCommercialSearchQuery('apex-infra-tender.pdf'), draftDoc);
    const byDraftCode = evaluateCommercialSearch(parseCommercialSearchQuery('QT-2026-0042'), draftDoc);

    expect(byRfqName.matched).toBe(true);
    expect(byDraftCode.matched).toBe(true);
    expect(byDraftCode.matchReasons.some((r) => r.includes('QT-2026-0042'))).toBe(true);
  });
});

describe('RFQ and Quotation library isolation and honest cross-search', () => {
  const WS_ID = '11111111-1111-4111-8111-111111111111';
  const MEMBER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const RFQ_ID = '33333333-3333-4333-8333-333333333333';
  const THREAD_ID = '44444444-4444-4444-8444-444444444444';

  function makeStub(handler: (serializedSql: string) => unknown[]): DatabaseService {
    return {
      withTenant: async (_ws: string, fn: (tx: { execute: (q: unknown) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
        const tx = {
          execute: async (query: unknown) => ({ rows: handler(JSON.stringify(query ?? {})) }),
        };
        return fn(tx);
      },
    } as unknown as DatabaseService;
  }

  it('RfqService.listLibrary isolates by creator for members and reports not_generated accurately', async () => {
    const queries: string[] = [];
    const rfqDb = makeStub((raw) => {
      queries.push(raw);
      if (raw.includes('FROM rfq_jobs')) {
        return [
          {
            id: RFQ_ID,
            thread_id: THREAD_ID,
            thread_title: 'Apex Infra Valve RFQ',
            turn_id: null,
            attachment_id: null,
            effective_audience: 'buyer',
            status: 'completed',
            total_regions: 1,
            total_lines: 2,
            processed_lines: 2,
            verified_count: 2,
            clarification_count: 0,
            unmatched_count: 0,
            failed_count: 0,
            manifest: {
              documentIntelligence: {
                clientNames: ['Apex Infrastructure Pvt Ltd'],
                emails: ['procurement@apexinfra.in'],
                phones: [],
                gstins: ['27AABCA1234F1Z5'],
                taxIds: ['27AABCA1234F1Z5'],
                documentDates: ['2026-12-07'],
                documentDateLabels: ['7 Dec 2026'],
                referenceNumbers: ['ENQ-2026-091'],
                locations: ['Pune'],
                itemCodes: ['VLV-BF-150'],
                keywords: ['butterfly', 'valves'],
                shortSummary: 'Apex Infrastructure Pvt Ltd · GSTIN 27AABCA1234F1Z5',
                rawExcerpt: 'Client: Apex Infrastructure Pvt Ltd',
              },
            },
            summary_text: '2 verified lines',
            created_by: MEMBER_A_ID,
            created_by_name: 'Member A',
            created_by_role: 'member',
            is_own_job: true,
            created_at: '2026-12-07T09:00:00.000Z',
            completed_at: '2026-12-07T09:01:00.000Z',
          },
        ];
      }
      if (raw.includes('FROM rfq_job_attachments')) {
        return [
          {
            rfq_job_id: RFQ_ID,
            attachment_id: '55555555-5555-4555-8555-555555555555',
            ordinal: 0,
            file_name: 'apex-infra-tender.pdf',
            format: 'pdf',
            status: 'parsed',
            regions_count: 1,
            lines_count: 2,
            unreadable_count: 0,
            manifest_json: {},
          },
        ];
      }
      return [];
    });

    const rfqService = new RfqService(rfqDb, {} as never, {} as never, {} as never, {} as never);
    const res = await rfqService.listLibrary(
      WS_ID,
      'buyer',
      { q: '27AABCA1234F1Z5' },
      { userId: MEMBER_A_ID, canViewAll: false },
    );

    expect(queries[0]).toContain(MEMBER_A_ID);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].quoteLinkage.quotationStatus).toBe('not_generated');
    expect(res.items[0].intelligence.gstins).toContain('27AABCA1234F1Z5');
    expect(res.stats.notGeneratedCount).toBe(1);
  });

  it('QuotationsService.listLibrary returns zero drafts and surfaces unmatchedRfqHints when RFQ was never quoted', async () => {
    const quoteDb = makeStub((raw) => {
      if (raw.includes('FROM rfq_jobs r')) {
        return [
          {
            id: RFQ_ID,
            thread_id: THREAD_ID,
            thread_title: 'Apex Infra Valve RFQ',
            status: 'completed',
            summary_text: 'Apex Infra requirement',
            manifest: {
              documentIntelligence: {
                clientNames: ['Apex Infrastructure Pvt Ltd'],
                emails: ['procurement@apexinfra.in'],
                phones: [],
                gstins: ['27AABCA1234F1Z5'],
                taxIds: ['27AABCA1234F1Z5'],
                documentDates: ['2026-12-07'],
                documentDateLabels: ['7 Dec 2026'],
                referenceNumbers: [],
                locations: [],
                itemCodes: ['VLV-BF-150'],
                keywords: ['valves'],
                shortSummary: 'Apex Infrastructure Pvt Ltd · 2 lines',
                rawExcerpt: '',
              },
            },
            created_at: '2026-12-07T09:00:00.000Z',
          },
        ];
      }
      if (raw.includes('FROM rfq_job_attachments')) {
        return [{ rfq_job_id: RFQ_ID, file_name: 'apex-infra-tender.pdf' }];
      }
      return [];
    });

    const quotations = new QuotationsService(
      quoteDb,
      { getTaxSettings: vi.fn().mockResolvedValue({}) } as never,
      { listSellerCompanyFacts: vi.fn().mockResolvedValue({}) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const res = await quotations.listLibrary(
      WS_ID,
      'buyer',
      { q: 'Apex Infrastructure' },
      { userId: MEMBER_A_ID, canViewAll: false },
    );

    expect(res.drafts).toEqual([]);
    expect(res.unmatchedRfqHints).toHaveLength(1);
    expect(res.unmatchedRfqHints[0].rfqJobId).toBe(RFQ_ID);
    expect(res.unmatchedRfqHints[0].hasActiveReview).toBe(false);
  });
});
