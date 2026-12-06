import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Authenticated } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser } from '../../../common/decorators/current.decorator.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { InvitationsService } from '../services/invitations.service.js';
import { WorkspacesService } from '../services/workspaces.service.js';

@ApiTags('me')
@Controller({ path: 'me', version: '1' })
export class MeController {
  constructor(
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(InvitationsService) private readonly invitations: InvitationsService,
  ) {}

  @Authenticated()
  @Get('workspaces')
  listWorkspaces(@CurrentUser() user: AuthContext) {
    return this.workspaces.listForUser(user.userId);
  }

  @Authenticated()
  @Get('invitations')
  listInvitations(@CurrentUser() user: AuthContext) {
    return this.invitations.listForUser(user);
  }
}
