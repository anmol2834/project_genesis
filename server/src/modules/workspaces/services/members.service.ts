import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import type { AppDatabase } from '../../../infrastructure/database/rls/tenant-context.js';
import { memberships, users, type WorkspaceRole } from '../../../infrastructure/database/schema/core.schema.js';
import { denyReason } from '../capabilities.js';
import type { WorkspaceAccess } from '../workspace.types.js';
import { AuditService } from './audit.service.js';
import { runWorkspaceMutation } from './workspace-mutation.js';

export interface MemberView {
  userId: string;
  email: string | null;
  displayName: string | null;
  role: WorkspaceRole;
  joinedAt: string;
  isYou: boolean;
}

@Injectable()
export class MembersService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(access: WorkspaceAccess, actorUserId: string): Promise<MemberView[]> {
    return this.database.withTenant(
      access.workspaceId,
      async (tx) => {
        const rows = await tx
          .select({
            userId: memberships.userId,
            role: memberships.role,
            joinedAt: memberships.createdAt,
            email: users.email,
            displayName: users.displayName,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.workspaceId, access.workspaceId))
          .orderBy(asc(memberships.createdAt));
        return rows.map((row) => ({
          userId: row.userId,
          email: row.email,
          displayName: row.displayName,
          role: row.role as WorkspaceRole,
          joinedAt: row.joinedAt.toISOString(),
          isYou: row.userId === actorUserId,
        }));
      },
      { userId: actorUserId },
    );
  }

  private async target(tx: AppDatabase, workspaceId: string, userId: string) {
    const [row] = await tx
      .select({ userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
      .limit(1);
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'member_not_found', 'Member not found');
    return { userId: row.userId, role: row.role as WorkspaceRole };
  }

  private deny(code: string | null): void {
    if (code) {
      const messages: Record<string, string> = {
        self_role_change: 'You cannot change your own role',
        self_transfer: 'You already own this workspace',
        insufficient_role: 'Your role does not allow this action',
        invalid_role: 'That role cannot be assigned here',
      };
      throw apiError(HttpStatus.FORBIDDEN, code, messages[code] ?? 'Not allowed');
    }
  }

  async changeRole(
    access: WorkspaceAccess,
    actorUserId: string,
    targetUserId: string,
    role: WorkspaceRole,
    requestId?: string,
  ): Promise<MemberView[]> {
    await runWorkspaceMutation(this.database, access.workspaceId, actorUserId, async (tx, actorRole) => {
      const target = await this.target(tx, access.workspaceId, targetUserId);
      this.deny(denyReason({ userId: actorUserId, role: actorRole }, target, { kind: 'change_role', to: role }));
      if (target.role === role) return;
      await tx
        .update(memberships)
        .set({ role })
        .where(and(eq(memberships.workspaceId, access.workspaceId), eq(memberships.userId, targetUserId)));
      await this.audit.record(tx, {
        workspaceId: access.workspaceId,
        actorUserId,
        action: 'member.role_changed',
        targetType: 'user',
        targetId: targetUserId,
        metadata: { from: target.role, to: role },
        requestId,
      });
    });
    return this.list(access, actorUserId);
  }

  /** Removes another member, or leaves the workspace when target is the actor. */
  async remove(
    access: WorkspaceAccess,
    actorUserId: string,
    targetUserId: string,
    requestId?: string,
  ): Promise<{ left: boolean }> {
    const left = targetUserId === actorUserId;
    await runWorkspaceMutation(this.database, access.workspaceId, actorUserId, async (tx, actorRole) => {
      const target = await this.target(tx, access.workspaceId, targetUserId);
      this.deny(denyReason({ userId: actorUserId, role: actorRole }, target, { kind: 'remove' }));
      await tx
        .delete(memberships)
        .where(and(eq(memberships.workspaceId, access.workspaceId), eq(memberships.userId, targetUserId)));
      await this.audit.record(tx, {
        workspaceId: access.workspaceId,
        actorUserId,
        action: left ? 'member.left' : 'member.removed',
        targetType: 'user',
        targetId: targetUserId,
        metadata: { role: target.role },
        requestId,
      });
    });
    return { left };
  }

  /** Promotes the target to owner and steps the current owner down to admin. */
  async transferOwnership(
    access: WorkspaceAccess,
    actorUserId: string,
    targetUserId: string,
    requestId?: string,
  ): Promise<MemberView[]> {
    await runWorkspaceMutation(this.database, access.workspaceId, actorUserId, async (tx, actorRole) => {
      const target = await this.target(tx, access.workspaceId, targetUserId);
      this.deny(denyReason({ userId: actorUserId, role: actorRole }, target, { kind: 'transfer_ownership' }));
      await tx
        .update(memberships)
        .set({ role: 'owner' })
        .where(and(eq(memberships.workspaceId, access.workspaceId), eq(memberships.userId, targetUserId)));
      await tx
        .update(memberships)
        .set({ role: 'admin' })
        .where(and(eq(memberships.workspaceId, access.workspaceId), eq(memberships.userId, actorUserId)));
      await this.audit.record(tx, {
        workspaceId: access.workspaceId,
        actorUserId,
        action: 'ownership.transferred',
        targetType: 'user',
        targetId: targetUserId,
        metadata: { previousRole: target.role },
        requestId,
      });
    });
    return this.list(access, actorUserId);
  }
}
