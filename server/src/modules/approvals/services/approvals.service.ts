import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { audit, one, q } from '../../knowledge/knowledge.db.js';
import { CommercialPricingService } from '../../pricing/services/commercial-pricing.service.js';
import type { ConversationActorScope } from '../../conversations/dto/conversation.contracts.js';

export const decideApprovalSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'revision_requested']),
  note: z.string().trim().max(1000).optional(),
});

@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(CommercialPricingService) private readonly pricing: CommercialPricingService,
  ) {}

  async listApprovals(ws: string, status?: string, limit = 50, actor?: ConversationActorScope) {
    return this.database.withTenant(ws, (tx) =>
      q<{
        id: string;
        draft_version_id: string;
        review_id: string;
        thread_id: string | null;
        rfq_job_id: string | null;
        draft_code: string;
        version_number: number;
        buyer_name: string | null;
        currency: string | null;
        totals_json: Record<string, unknown>;
        effective_audience: string;
        template_id: string | null;
        pdf_status: string | null;
        requested_by: string | null;
        requester_email: string | null;
        requester_name: string | null;
        reviewer_id: string | null;
        reviewer_email: string | null;
        reviewer_name: string | null;
        status: string;
        policy_reason: string;
        decision_note: string | null;
        decided_at: string | null;
        created_at: string;
      }>(
        tx,
        sql`SELECT a.id, a.draft_version_id, d.review_id, qr.thread_id, qr.rfq_job_id,
                   d.draft_code, d.version_number,
                   d.buyer_name, d.currency, d.totals_json, d.effective_audience,
                   d.template_id, d.pdf_status,
                   a.requested_by, ru.email AS requester_email, ru.display_name AS requester_name,
                   a.reviewer_id, rv.email AS reviewer_email, rv.display_name AS reviewer_name,
                   a.status, a.policy_reason, a.decision_note, a.decided_at, a.created_at
            FROM quote_approvals a
            JOIN quote_draft_versions d ON d.workspace_id = a.workspace_id AND d.id = a.draft_version_id
            LEFT JOIN quote_reviews qr ON qr.workspace_id = d.workspace_id AND qr.id = d.review_id
            LEFT JOIN users ru ON ru.id = a.requested_by
            LEFT JOIN users rv ON rv.id = a.reviewer_id
            WHERE a.workspace_id = ${ws}
              ${status ? sql`AND a.status = ${status}` : sql``}
              ${actor && !actor.canViewAll ? sql`AND (d.created_by = ${actor.userId} OR a.requested_by = ${actor.userId})` : sql``}
            ORDER BY (a.status = 'pending') DESC, a.created_at DESC
            LIMIT ${Math.min(100, Math.max(1, limit))}`,
      ),
    );
  }

  async decideApproval(
    ws: string,
    userId: string,
    approvalId: string,
    input: z.infer<typeof decideApprovalSchema>,
  ) {
    const taxSettings = await this.pricing.getTaxSettings(ws);

    return this.database.withTenant(
      ws,
      async (tx) => {
        const approval = await one<{
          id: string;
          draft_version_id: string;
          requested_by: string | null;
          status: string;
          policy_reason: string;
        }>(
          tx,
          sql`SELECT id, draft_version_id, requested_by, status, policy_reason
              FROM quote_approvals
              WHERE workspace_id = ${ws} AND id = ${approvalId}
              FOR UPDATE`,
        );

        if (!approval) {
          throw apiError(HttpStatus.NOT_FOUND, 'approval_not_found', 'Approval request not found.');
        }
        if (approval.status !== 'pending') {
          throw apiError(
            HttpStatus.CONFLICT,
            'approval_already_decided',
            `Approval request has already been decided (${approval.status}).`,
          );
        }

        if (taxSettings.enforceSeparationOfDuties && approval.requested_by && approval.requested_by === userId) {
          throw apiError(
            HttpStatus.FORBIDDEN,
            'separation_of_duties_violation',
            'Separation of duties is enabled: the user who generated this quotation draft cannot approve or decide it. Another authorized reviewer must decide.',
          );
        }

        const decidedAt = new Date().toISOString();
        await tx.execute(sql`
          UPDATE quote_approvals
          SET status = ${input.decision},
              reviewer_id = ${userId},
              decision_note = ${input.note ?? null},
              decided_at = ${decidedAt}::timestamptz,
              updated_at = now()
          WHERE workspace_id = ${ws} AND id = ${approvalId}`);

        await tx.execute(sql`
          UPDATE quote_draft_versions
          SET approval_status = ${input.decision}
          WHERE workspace_id = ${ws} AND id = ${approval.draft_version_id}`);

        await audit(tx, {
          workspaceId: ws,
          userId,
          action: `quote.approval.${input.decision}`,
          targetType: 'quote_approval',
          targetId: approvalId,
          metadata: {
            draftVersionId: approval.draft_version_id,
            decision: input.decision,
            note: input.note ?? null,
          },
        });

        return {
          id: approvalId,
          draftVersionId: approval.draft_version_id,
          status: input.decision,
          reviewerId: userId,
          decisionNote: input.note ?? null,
          decidedAt,
        };
      },
      { userId },
    );
  }
}
