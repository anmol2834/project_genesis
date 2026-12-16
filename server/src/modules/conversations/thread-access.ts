import { HttpStatus } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../common/utils/api-error.js';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';
import { one } from '../knowledge/knowledge.db.js';
import type { WorkspaceAccess } from '../workspaces/workspace.types.js';
import type { ConversationActorScope } from './dto/conversation.contracts.js';

export function actorScopeFromAccess(userId: string, access: WorkspaceAccess): ConversationActorScope {
  return {
    userId,
    canViewAll: access.capabilities.includes('conversations.view_all'),
  };
}

/**
 * Enforces strict per-member thread isolation:
 *  - Members can read and write ONLY conversations they created (`created_by = actor.userId`).
 *  - Owners & Admins (`conversations.view_all`) can inspect all workspace conversations in read mode,
 *    including teammate creator identity, but are read-only (`403 thread_read_only`) on threads they did not create.
 */
export async function assertConversationThreadAccess(
  database: DatabaseService,
  ws: string,
  threadId: string,
  actor: ConversationActorScope | undefined,
  mode: 'read' | 'write',
  notFoundCode = 'thread_not_found',
  notFoundMessage = 'Conversation thread not found.',
): Promise<{ id: string; createdBy: string | null }> {
  const row = await database.withTenant(ws, (tx) =>
    one<{ id: string; created_by: string | null }>(
      tx,
      sql`SELECT id, created_by
          FROM conversation_threads
          WHERE workspace_id = ${ws} AND id = ${threadId} AND archived_at IS NULL`,
    ),
  );
  if (!row) {
    throw apiError(HttpStatus.NOT_FOUND, notFoundCode, notFoundMessage);
  }
  if (!actor) {
    return { id: row.id, createdBy: row.created_by };
  }
  const isCreator = Boolean(row.created_by && row.created_by === actor.userId);
  if (mode === 'read') {
    if (!actor.canViewAll && !isCreator) {
      throw apiError(HttpStatus.NOT_FOUND, notFoundCode, notFoundMessage);
    }
    return { id: row.id, createdBy: row.created_by };
  }
  if (!isCreator) {
    if (actor.canViewAll) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'thread_read_only',
        'You have read-only visibility into teammate conversations. Start a new chat of your own to send messages.',
      );
    }
    throw apiError(HttpStatus.NOT_FOUND, notFoundCode, notFoundMessage);
  }
  return { id: row.id, createdBy: row.created_by };
}
