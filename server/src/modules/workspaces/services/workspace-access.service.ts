import { Inject, Injectable } from '@nestjs/common';
import { and, eq, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import type { AppDatabase } from '../../../infrastructure/database/rls/tenant-context.js';
import { memberships, workspaces, type WorkspaceRole } from '../../../infrastructure/database/schema/core.schema.js';
import { capabilitiesFor } from '../capabilities.js';
import type { WorkspaceAccess } from '../workspace.types.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export type WorkspaceSelector = { id: string } | { slug: string };

/**
 * Resolves the canonical workspace and the caller's *current* membership. The
 * selector (id or slug) only names a workspace; access always comes from the
 * memberships table at request time.
 */
@Injectable()
export class WorkspaceAccessService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async resolve(userId: string, selector: WorkspaceSelector): Promise<WorkspaceAccess | null> {
    if ('id' in selector && !UUID_RE.test(selector.id)) return null;
    if ('slug' in selector && !SLUG_RE.test(selector.slug)) return null;
    return this.database.withUserContext(userId, (tx) => this.resolveInTx(tx, userId, selector));
  }

  async resolveInTx(
    tx: AppDatabase,
    userId: string,
    selector: WorkspaceSelector,
  ): Promise<WorkspaceAccess | null> {
    const match: SQL =
      'id' in selector ? eq(workspaces.id, selector.id) : eq(workspaces.slug, selector.slug);
    const [row] = await tx
      .select({
        workspaceId: workspaces.id,
        slug: workspaces.slug,
        name: workspaces.name,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(and(eq(memberships.userId, userId), match))
      .limit(1);
    if (!row) return null;
    return { ...row, role: row.role as WorkspaceRole, capabilities: capabilitiesFor(row.role as WorkspaceRole) };
  }

  /** Lightweight re-check used by long-lived streams. */
  async isMember(userId: string, workspaceId: string): Promise<boolean> {
    return (await this.resolve(userId, { id: workspaceId })) !== null;
  }
}
