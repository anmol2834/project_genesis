import { HttpStatus } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import type { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { type AppDatabase, pgErrorOf } from '../../../infrastructure/database/rls/tenant-context.js';
import { memberships, workspaces, type WorkspaceRole } from '../../../infrastructure/database/schema/core.schema.js';

/**
 * Runs a sensitive workspace mutation: one tenant transaction, the workspace
 * row locked FOR UPDATE (serializing every membership change for that
 * workspace), and the actor's role re-read *inside* the lock so a concurrent
 * demotion or removal is always observed. Last-owner violations raised by the
 * deferred database trigger at COMMIT map to 409.
 */
export async function runWorkspaceMutation<T>(
  database: DatabaseService,
  workspaceId: string,
  actorUserId: string,
  fn: (tx: AppDatabase, actorRole: WorkspaceRole) => Promise<T>,
): Promise<T> {
  try {
    return await database.withTenant(
      workspaceId,
      async (tx) => {
        const [locked] = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for('update');
        if (!locked) {
          throw apiError(HttpStatus.NOT_FOUND, 'workspace_not_found', 'Workspace not found');
        }
        const [actor] = await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, actorUserId)))
          .limit(1);
        if (!actor) {
          throw apiError(HttpStatus.NOT_FOUND, 'workspace_not_found', 'Workspace not found');
        }
        return fn(tx, actor.role as WorkspaceRole);
      },
      { userId: actorUserId },
    );
  } catch (error) {
    const pg = pgErrorOf(error);
    if (pg.code === '23514' && pg.constraint === 'memberships_last_owner') {
      throw apiError(
        HttpStatus.CONFLICT,
        'last_owner',
        'A workspace must keep at least one owner. Transfer ownership first.',
      );
    }
    if (pg.code === '40001' || pg.code === '40P01') {
      throw apiError(HttpStatus.CONFLICT, 'concurrent_change', 'Another change happened at the same time; retry');
    }
    throw error;
  }
}
