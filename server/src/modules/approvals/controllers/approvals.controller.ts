import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { actorScopeFromAccess } from '../../conversations/thread-access.js';
import { ApprovalsService, decideApprovalSchema } from '../services/approvals.service.js';

const uuid = z.string().uuid();

@ApiTags('approvals')
@Controller({ path: 'workspaces/:workspaceId/approvals', version: '1' })
export class ApprovalsController {
  constructor(@Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}

  @RequireWorkspace('quotes.review')
  @Get()
  list(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        status: z.enum(['pending', 'approved', 'rejected', 'revision_requested', 'invalidated']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
    })
    query: { status?: string; limit?: number },
  ) {
    return this.approvals.listApprovals(
      access.workspaceId,
      query.status,
      query.limit,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.approve')
  @Post(':approvalId/decision')
  @HttpCode(200)
  decide(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('approvalId', { schema: uuid }) approvalId: string,
    @Body({ schema: decideApprovalSchema }) body: z.infer<typeof decideApprovalSchema>,
  ) {
    return this.approvals.decideApproval(access.workspaceId, user.userId, approvalId, body);
  }
}
