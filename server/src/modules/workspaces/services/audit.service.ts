import { Injectable } from '@nestjs/common';
import type { AppDatabase } from '../../../infrastructure/database/rls/tenant-context.js';
import { auditEvents } from '../../../infrastructure/database/schema/core.schema.js';

export type AuditAction =
  | 'workspace.created'
  | 'workspace.updated'
  | 'workspace.deleted'
  | 'invitation.created'
  | 'invitation.resent'
  | 'invitation.revoked'
  | 'invitation.accepted'
  | 'member.role_changed'
  | 'member.removed'
  | 'member.left'
  | 'ownership.transferred';

export interface AuditEventInput {
  workspaceId: string | null;
  actorUserId: string;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  /** Never put tokens, cookies or secrets in metadata. */
  metadata?: Record<string, string | number | boolean | null>;
  requestId?: string;
}

/** Writes audit rows inside the caller's transaction (same commit or none). */
@Injectable()
export class AuditService {
  async record(tx: AppDatabase, event: AuditEventInput): Promise<void> {
    await tx.insert(auditEvents).values({
      workspaceId: event.workspaceId,
      actorUserId: event.actorUserId,
      action: event.action,
      targetType: event.targetType ?? null,
      targetId: event.targetId ?? null,
      metadata: event.metadata ?? {},
      requestId: event.requestId ?? null,
    });
  }
}
