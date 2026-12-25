import { describe, expect, it, vi } from 'vitest';
import { ROLE_CAPABILITIES, hasCapability } from '../workspaces/capabilities.js';
import { assertConversationThreadAccess } from './thread-access.js';
import { ConversationService } from './services/conversation.service.js';
import { ConversationWorkflowService } from './services/conversation-workflow.service.js';
import { QuotationsService } from '../quotations/services/quotations.service.js';
import { RfqService } from '../rfq/services/rfq.service.js';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const THREAD_A_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TURN_A_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const REVIEW_A_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const DRAFT_A_ID = '12121212-1212-4121-8121-121212121212';
const RFQ_A_ID = '34343434-3434-4343-8343-343434343434';

function makeDbStub(
  handler: (sqlText: string, params: unknown[]) => unknown[],
): DatabaseService {
  return {
    withTenant: async (_ws: string, fn: (tx: { execute: (q: unknown) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
      const tx = {
        execute: async (query: unknown) => {
          // Drizzle sql`` tag objects are transformed into strings/params only at runtime, so we extract chunks cleanly
          const serialized = JSON.stringify(query ?? {});
          const rows = handler(serialized, []);
          return { rows };
        },
      };
      return fn(tx);
    },
  } as unknown as DatabaseService;
}

describe('Role capabilities and chat/workspace isolation', () => {
  it('enforces member restrictions and owner/admin management capabilities', () => {
    expect(hasCapability('member', 'knowledge.read')).toBe(true);
    expect(hasCapability('member', 'quotes.review')).toBe(true);
    expect(hasCapability('member', 'quotes.generate_draft')).toBe(true);

    // Locked areas for member
    expect(hasCapability('member', 'knowledge.manage')).toBe(false);
    expect(hasCapability('member', 'knowledge.import')).toBe(false);
    expect(hasCapability('member', 'knowledge.publish')).toBe(false);
    expect(hasCapability('member', 'integrations.manage')).toBe(false);
    expect(hasCapability('member', 'usage.read')).toBe(false);
    expect(hasCapability('member', 'billing.read')).toBe(false);
    expect(hasCapability('member', 'billing.manage')).toBe(false);
    expect(hasCapability('member', 'tax.manage')).toBe(false);
    expect(hasCapability('member', 'conversations.view_all')).toBe(false);
    expect(hasCapability('member', 'quotes.approve')).toBe(false);

    // Owners and Admins retain full management + read-only all-conversations audit visibility
    for (const role of ['owner', 'admin'] as const) {
      expect(ROLE_CAPABILITIES[role]).toContain('conversations.view_all');
      expect(ROLE_CAPABILITIES[role]).toContain('knowledge.manage');
      expect(ROLE_CAPABILITIES[role]).toContain('integrations.manage');
      expect(ROLE_CAPABILITIES[role]).toContain('usage.read');
      expect(ROLE_CAPABILITIES[role]).toContain('billing.read');
      expect(ROLE_CAPABILITIES[role]).toContain('tax.manage');
      expect(ROLE_CAPABILITIES[role]).toContain('quotes.approve');
    }
  });

  it('assertConversationThreadAccess enforces Member isolation and Admin read-only audit', async () => {
    const db = makeDbStub(() => [{ id: THREAD_A_ID, created_by: MEMBER_A_ID }]);

    // Member A owns thread -> read & write succeed
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: MEMBER_A_ID, canViewAll: false }, 'read'),
    ).resolves.toEqual({ id: THREAD_A_ID, createdBy: MEMBER_A_ID });
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: MEMBER_A_ID, canViewAll: false }, 'write'),
    ).resolves.toEqual({ id: THREAD_A_ID, createdBy: MEMBER_A_ID });

    // Member B cannot discover Member A's thread -> 404 thread_not_found
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: MEMBER_B_ID, canViewAll: false }, 'read'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: MEMBER_B_ID, canViewAll: false }, 'write'),
    ).rejects.toMatchObject({ status: 404 });

    // Admin CAN read Member A's thread, but writing fails with 403 thread_read_only
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: ADMIN_ID, canViewAll: true }, 'read'),
    ).resolves.toEqual({ id: THREAD_A_ID, createdBy: MEMBER_A_ID });
    await expect(
      assertConversationThreadAccess(db, WS_ID, THREAD_A_ID, { userId: ADMIN_ID, canViewAll: true }, 'write'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('ConversationService filters listThreads by actor, blocks cross-member reads, and blocks Admin writes on Member threads', async () => {
    const queries: string[] = [];
    const db = {
      withTenant: async (_ws: string, fn: (tx: { execute: (q: unknown) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
        const tx = {
          execute: async (query: unknown) => {
            const raw = JSON.stringify(query ?? {});
            queries.push(raw);
            if (raw.includes('FROM conversation_threads t') && raw.includes('turn_count')) {
              return {
                rows: [
                  {
                    id: THREAD_A_ID,
                    title: 'Member A inquiry',
                    channel: 'workspace_chat',
                    default_audience: 'buyer',
                    active_revision: 1,
                    created_at: '2026-12-15T10:00:00.000Z',
                    updated_at: '2026-12-15T10:00:00.000Z',
                    turn_count: 1,
                    created_by: MEMBER_A_ID,
                    created_by_name: 'Member A',
                    created_by_email: 'a@example.com',
                    created_by_role: 'member',
                    is_own_thread: false,
                    can_reply: false,
                  },
                ],
              };
            }
            if (raw.includes('FROM conversation_turns') && raw.includes('ORDER BY turn_ordinal')) {
              return { rows: [] };
            }
            if (raw.includes('conversation_threads')) {
              return {
                rows: [
                  {
                    id: THREAD_A_ID,
                    title: 'Member A inquiry',
                    channel: 'workspace_chat',
                    default_audience: 'buyer',
                    active_revision: 1,
                    memory_state: {},
                    created_by: MEMBER_A_ID,
                    created_by_name: 'Member A',
                    created_by_email: 'a@example.com',
                    created_by_role: 'member',
                    created_at: '2026-12-15T10:00:00.000Z',
                    updated_at: '2026-12-15T10:00:00.000Z',
                  },
                ],
              };
            }
            return { rows: [] };
          },
        };
        return fn(tx);
      },
    } as unknown as DatabaseService;

    const svc = new ConversationService(
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    // 1) Member B listThreads passes t.created_by filter with MEMBER_B_ID (never sees Admin or Member A threads)
    queries.length = 0;
    await svc.listThreads(WS_ID, 40, { userId: MEMBER_B_ID, canViewAll: false });
    expect(queries[0]).toContain(MEMBER_B_ID);
    expect(queries[0]).toContain('created_by');

    // 2) Admin listThreads returns teammate metadata + is_own_thread / can_reply
    queries.length = 0;
    const adminThreads = await svc.listThreads(WS_ID, 40, { userId: ADMIN_ID, canViewAll: true });
    expect(adminThreads[0]).toMatchObject({
      created_by_name: 'Member A',
      created_by_role: 'member',
      is_own_thread: false,
      can_reply: false,
    });

    // 3) Member B cannot read Member A thread (404), whereas Admin gets read-only thread (isOwnThread: false, canReply: false)
    await expect(
      svc.getThread(WS_ID, THREAD_A_ID, 'buyer', { userId: MEMBER_B_ID, canViewAll: false }),
    ).rejects.toMatchObject({ status: 404 });

    const adminView = await svc.getThread(WS_ID, THREAD_A_ID, 'buyer', { userId: ADMIN_ID, canViewAll: true });
    expect(adminView.createdByName).toBe('Member A');
    expect(adminView.isOwnThread).toBe(false);
    expect(adminView.canReply).toBe(false);

    // 4) Admin cannot submit turn, cancel turn, or record decision in Member A's thread (403 thread_read_only)
    await expect(
      svc.submitTurn(
        {
          workspaceId: WS_ID,
          actorId: ADMIN_ID,
          effectiveAudience: 'buyer',
          capabilities: [...ROLE_CAPABILITIES.admin],
          currentTime: '2026-12-15T10:00:00.000Z',
          channel: 'workspace_chat',
        },
        {
          requestId: 'admin-write-attempt',
          threadId: THREAD_A_ID,
          message: 'Trying to reply in member thread',
          attachmentIds: [],
          requestedAudience: 'buyer',
        },
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expect(svc.cancelTurn(WS_ID, ADMIN_ID, TURN_A_ID, true)).rejects.toMatchObject({ status: 403 });
    await expect(
      svc.recordThreadDecision(
        WS_ID,
        ADMIN_ID,
        THREAD_A_ID,
        { decisionKey: 'k1', requirementId: 'r1', fieldKey: 'qty', status: 'skipped' },
        true,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('ConversationWorkflowService keeps Admin workflow inspection side-effect free and blocks mutations', async () => {
    const db = makeDbStub((raw) => {
      if (raw.includes('FROM conversation_threads')) {
        return [{ id: THREAD_A_ID, created_by: MEMBER_A_ID }];
      }
      if (raw.includes('FROM conversation_workflow_actions')) {
        return [
          {
            id: 'act-1',
            review_id: REVIEW_A_ID,
            workflow_id: 'wf_test',
            action_kind: 'review_quote',
            state: 'proposed',
            effective_audience: 'buyer',
            revision: 1,
            dependency_version: 'r1:review',
            payload_json: {},
            receipt_json: null,
            settled_at: null,
          },
        ];
      }
      return [];
    });

    const quotationsMock = {
      getReview: vi.fn().mockResolvedValue({
        id: REVIEW_A_ID,
        status: 'IN_REVIEW',
        revision: 1,
        sellerLogoAssetId: null,
        sellerLogoSkipped: true,
        templateId: '01-executive-letter',
        templateVersion: '1.0.0',
        templateSelectionReason: 'default',
        buyerName: 'Acme Corp',
        buyerDetails: { phone: '+91 98765 43210' },
        totals: { subtotal: '1000', discountTotal: '0', taxTotal: '180', grandTotal: '1180', currency: 'INR' },
        lines: [{ id: 'line-1', excluded: false, quotedQuantity: '2', itemKind: 'product_variant', stockStatus: 'available' }],
        unresolvedDecisions: [],
        drafts: [],
      }),
    };
    const brandAssetsMock = {
      resolveSellerLogo: vi.fn().mockResolvedValue({ status: 'absent' }),
    };

    const wfService = new ConversationWorkflowService(
      db,
      quotationsMock as never,
      {} as never,
      {} as never,
      brandAssetsMock as never,
    );
    const proposeSpy = vi.spyOn(wfService, 'proposeAction');

    const res = await wfService.getThreadWorkflow(
      WS_ID,
      THREAD_A_ID,
      'buyer',
      [...ROLE_CAPABILITIES.admin],
      { userId: ADMIN_ID, canViewAll: true },
    );

    expect(res.canWrite).toBe(false);
    expect(res.workflow?.nextAction?.kind).toBe('review_quote');
    // Crucial: read-only inspection NEVER writes or supersedes Member A's proposed actions!
    expect(proposeSpy).not.toHaveBeenCalled();

    // Writing into Member A's workflow via retired manual selection throws HTTP 410 Gone
    await expect(
      wfService.startQuoteFromSelection(
        WS_ID,
        { userId: ADMIN_ID, capabilities: [...ROLE_CAPABILITIES.admin] },
        THREAD_A_ID,
        { audience: 'buyer', items: [{ entityId: DRAFT_A_ID, quantity: '1' }], idempotencyKey: 'retired-admin-1' },
      ),
    ).rejects.toMatchObject({ status: 410 });
  });

  it('QuotationsService & RfqService deny Admin writes on Member reviews/drafts/RFQs while allowing read inspection', async () => {
    const quoteDb = makeDbStub((raw) => {
      if (raw.includes('FROM quote_reviews')) {
        return [
          {
            id: REVIEW_A_ID,
            thread_id: THREAD_A_ID,
            rfq_job_id: null,
            buyer_name: 'Buyer',
            buyer_scope: null,
            effective_audience: 'buyer',
            currency: 'INR',
            status: 'IN_REVIEW',
            revision: 1,
            tax_settings_snapshot: {},
            terms_json: {},
            unresolved_decisions: [],
            totals_json: {},
            dependency_versions: {},
            template_id: '01-executive-letter',
            template_version: '1.0.0',
            template_selection_reason: null,
            template_selection_mode: 'auto',
            seller_logo_asset_id: null,
            seller_logo_skipped: true,
            buyer_details_json: {},
            locale: 'en-IN',
            created_by: MEMBER_A_ID,
            updated_by: MEMBER_A_ID,
            cancelled_at: null,
            created_at: '2026-12-15T10:00:00.000Z',
            updated_at: '2026-12-15T10:00:00.000Z',
          },
        ];
      }
      if (raw.includes('FROM quote_draft_versions')) {
        return [
          {
            id: DRAFT_A_ID,
            review_id: REVIEW_A_ID,
            version_number: 1,
            draft_code: 'QT-1',
            effective_audience: 'buyer',
            buyer_name: 'Buyer',
            currency: 'INR',
            approval_status: 'not_required',
            snapshot_digest: 'sha',
            snapshot_payload: {},
            totals_json: {},
            evidence_refs: [],
            template_id: '01-executive-letter',
            template_version: '1.0.0',
            logo_asset_hash: null,
            locale: 'en-IN',
            pdf_object_key: null,
            pdf_status: 'failed',
            pdf_sha256: null,
            pdf_size_bytes: null,
            pdf_page_count: null,
            pdf_render_ms: null,
            pdf_error: null,
            pdf_attempts: 1,
            pdf_rendered_at: null,
            pdf_cache_key: null,
            created_by: MEMBER_A_ID,
            created_at: '2026-12-15T10:00:00.000Z',
          },
        ];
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
      {} as never,
    );

    // Admin can read Member A's review & draft, Member B gets 404
    await expect(
      quotations.getDraft(WS_ID, DRAFT_A_ID, 'buyer', { userId: ADMIN_ID, canViewAll: true }),
    ).resolves.toMatchObject({ id: DRAFT_A_ID });
    await expect(
      quotations.getDraft(WS_ID, DRAFT_A_ID, 'buyer', { userId: MEMBER_B_ID, canViewAll: false }),
    ).rejects.toMatchObject({ status: 404 });

    // Admin cannot patch review or retry draft PDF on Member A's quote -> 403 quote_read_only
    await expect(
      quotations.patchReview(WS_ID, ADMIN_ID, 'buyer', REVIEW_A_ID, { expectedRevision: 1, audience: 'buyer', buyerName: 'Hijack' }, true),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      quotations.retryDraftPdf(WS_ID, ADMIN_ID, DRAFT_A_ID, 'buyer', true),
    ).rejects.toMatchObject({ status: 403 });

    const rfqDb = makeDbStub((raw) => {
      if (raw.includes('FROM rfq_jobs')) {
        return [{ id: RFQ_A_ID, created_by: MEMBER_A_ID, effective_audience: 'buyer', status: 'completed' }];
      }
      return [];
    });
    const rfq = new RfqService(rfqDb, {} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(rfq.cancel(WS_ID, ADMIN_ID, RFQ_A_ID, true)).rejects.toMatchObject({ status: 403 });
    await expect(rfq.cancel(WS_ID, MEMBER_B_ID, RFQ_A_ID, false)).rejects.toMatchObject({ status: 404 });
    await expect(rfq.retryFailed(WS_ID, ADMIN_ID, RFQ_A_ID, true)).rejects.toMatchObject({ status: 403 });
  });
});
