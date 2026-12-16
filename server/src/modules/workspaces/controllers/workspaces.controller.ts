import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Authenticated, RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { invitationThrottle } from '../../../common/utils/throttle.util.js';
import { BUSINESS_TYPES } from '../../../infrastructure/database/schema/core.schema.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { InvitationsService } from '../services/invitations.service.js';
import { MembersService } from '../services/members.service.js';
import { WorkspacesService } from '../services/workspaces.service.js';
import type { WorkspaceAccess } from '../workspace.types.js';

const uuid = z.string().uuid();

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().min(3).max(48).optional(),
  idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/),
  businessType: z.enum(BUSINESS_TYPES),
  displayName: z.string().trim().min(1).max(120).optional(),
});

const updateSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    businessType: z.enum(BUSINESS_TYPES).optional(),
  })
  .refine((v) => v.name !== undefined || v.businessType !== undefined, { message: 'Nothing to update' });
const roleSchema = z.object({ role: z.enum(['owner', 'admin', 'member']) });
const transferSchema = z.object({ userId: uuid });
const deleteWorkspaceSchema = z.object({ confirm: z.string().trim().min(1).max(120) });
const inviteSchema = z.object({
  email: z.string().trim().min(3).max(254),
  role: z.enum(['admin', 'member']).default('member'),
});

const requestIdOf = (request: FastifyRequest) => (typeof request.id === 'string' ? request.id : undefined);

@ApiTags('workspaces')
@Controller({ path: 'workspaces', version: '1' })
export class WorkspacesController {
  constructor(
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(InvitationsService) private readonly invitations: InvitationsService,
  ) {}

  @Authenticated()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  async create(
    @CurrentUser() user: AuthContext,
    @Body({ schema: createWorkspaceSchema }) body: z.infer<typeof createWorkspaceSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.workspaces.create(user, body, requestIdOf(request));
  }

  @RequireWorkspace('workspace.read')
  @Get('by-slug/:slug')
  bySlug(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.workspaces.context(user, access);
  }

  @RequireWorkspace('workspace.read')
  @Get(':workspaceId')
  byId(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.workspaces.context(user, access);
  }

  @RequireWorkspace('workspace.update')
  @Patch(':workspaceId')
  update(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: updateSchema }) body: z.infer<typeof updateSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.workspaces.update(user, access, body, requestIdOf(request));
  }

  @RequireWorkspace('workspace.delete')
  @Delete(':workspaceId')
  @HttpCode(200)
  deleteOrganization(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: deleteWorkspaceSchema }) body: z.infer<typeof deleteWorkspaceSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.workspaces.deleteOrganization(user, access, body.confirm, requestIdOf(request));
  }

  @RequireWorkspace('audit.read')
  @Get(':workspaceId/audit-events')
  auditEvents(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.workspaces.listAuditEvents(access, user.userId);
  }

  @RequireWorkspace('members.read')
  @Get(':workspaceId/members')
  listMembers(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.members.list(access, user.userId);
  }

  @RequireWorkspace('members.manage')
  @Patch(':workspaceId/members/:userId')
  changeRole(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('userId', { schema: uuid }) targetUserId: string,
    @Body({ schema: roleSchema }) body: z.infer<typeof roleSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.members.changeRole(access, user.userId, targetUserId, body.role, requestIdOf(request));
  }

  /** Any member may remove themself (leave); removing others is role-checked. */
  @RequireWorkspace('workspace.read')
  @Delete(':workspaceId/members/:userId')
  removeMember(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('userId', { schema: uuid }) targetUserId: string,
    @Req() request: FastifyRequest,
  ) {
    return this.members.remove(access, user.userId, targetUserId, requestIdOf(request));
  }

  @RequireWorkspace('ownership.transfer')
  @Post(':workspaceId/ownership-transfer')
  @HttpCode(200)
  transfer(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: transferSchema }) body: z.infer<typeof transferSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.members.transferOwnership(access, user.userId, body.userId, requestIdOf(request));
  }

  @RequireWorkspace('invitations.read')
  @Get(':workspaceId/invitations')
  listInvitations(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.invitations.list(access, user.userId);
  }

  @RequireWorkspace('invitations.manage')
  @Throttle(invitationThrottle())
  @Post(':workspaceId/invitations')
  createInvitation(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: inviteSchema }) body: z.infer<typeof inviteSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.invitations.create(access, user.userId, body, requestIdOf(request));
  }

  @RequireWorkspace('invitations.manage')
  @Throttle(invitationThrottle())
  @Delete(':workspaceId/invitations/:invitationId')
  revokeInvitation(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('invitationId', { schema: uuid }) invitationId: string,
    @Req() request: FastifyRequest,
  ) {
    return this.invitations.revoke(access, user.userId, invitationId, requestIdOf(request));
  }

  @RequireWorkspace('invitations.manage')
  @Throttle(invitationThrottle())
  @Post(':workspaceId/invitations/:invitationId/resend')
  @HttpCode(200)
  resendInvitation(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('invitationId', { schema: uuid }) invitationId: string,
    @Req() request: FastifyRequest,
  ) {
    return this.invitations.resend(access, user.userId, invitationId, requestIdOf(request));
  }
}
