import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InvitationsController } from './controllers/invitations.controller.js';
import { MeController } from './controllers/me.controller.js';
import { WorkspacesController } from './controllers/workspaces.controller.js';
import { AuditService } from './services/audit.service.js';
import { InvitationsService } from './services/invitations.service.js';
import { MembersService } from './services/members.service.js';
import { WorkspaceAccessService } from './services/workspace-access.service.js';
import { WorkspacesService } from './services/workspaces.service.js';

@Module({
  imports: [IdentityModule],
  controllers: [WorkspacesController, MeController, InvitationsController],
  providers: [WorkspaceAccessService, WorkspacesService, MembersService, InvitationsService, AuditService],
  exports: [WorkspaceAccessService],
})
export class WorkspacesModule {}
