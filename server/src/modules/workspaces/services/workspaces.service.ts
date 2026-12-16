import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import type { AppDatabase } from '../../../infrastructure/database/rls/tenant-context.js';
import {
  auditEvents,
  memberships,
  users,
  workspaces,
  type BusinessType,
  type WorkspaceRole,
} from '../../../infrastructure/database/schema/core.schema.js';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { UsersService } from '../../identity/services/users.service.js';
import { capabilitiesFor } from '../capabilities.js';
import { isUsableSlug, normalizeSlug, slugCandidates } from '../slug.util.js';
import type { WorkspaceAccess } from '../workspace.types.js';
import { AuditService } from './audit.service.js';
import { runWorkspaceMutation } from './workspace-mutation.js';

export interface CreateWorkspaceInput {
  name: string;
  slug?: string;
  idempotencyKey: string;
  businessType: BusinessType;
  displayName?: string;
}

export interface UpdateWorkspaceInput {
  name?: string;
  businessType?: BusinessType;
}

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  businessType: BusinessType | null;
  role: WorkspaceRole;
  joinedAt: string;
}

const WORKSPACE_STORAGE_KEY_SOURCES = [
  { table: 'storage_artifacts', column: 'object_key' },
  { table: 'knowledge_source_versions', column: 'object_key' },
  { table: 'knowledge_uploads', column: 'object_key' },
  { table: 'conversation_attachments', column: 'object_key' },
  { table: 'workspace_brand_assets', column: 'object_key' },
  { table: 'quote_draft_versions', column: 'pdf_object_key' },
] as const;

/**
 * Child tables deleted explicitly inside the tenant transaction in reverse dependency
 * order so NO ACTION / RESTRICT foreign keys (e.g., quote_drafts_challenge_fk,
 * knowledge_entities_*) are cleared safely before deleting the parent workspace row.
 */
const WORKSPACE_CLEANUP_TABLES = [
  'quote_approvals',
  'quote_draft_versions',
  'quote_confirmation_challenges',
  'quote_review_lines',
  'quote_reviews',
  'conversation_workflow_actions',
  'workspace_brand_assets',
  'workspace_tax_settings',
  'rfq_line_results',
  'rfq_job_attachments',
  'rfq_lines',
  'rfq_jobs',
  'retrieval_page_idempotency',
  'retrieval_result_sessions',
  'conversation_decisions',
  'conversation_turn_events',
  'conversation_turn_requirements',
  'conversation_idempotency_keys',
  'channel_events',
  'retrieval_traces',
  'conversation_turns',
  'conversation_attachments',
  'conversation_threads',
  'stock_current_projections',
  'stock_verification_observations',
  'chunk_evidence',
  'entity_capabilities',
  'knowledge_aliases',
  'knowledge_embeddings',
  'knowledge_chunks',
  'knowledge_commercial_observations',
  'knowledge_facts',
  'knowledge_entities',
  'knowledge_evidence',
  'knowledge_review_issues',
  'knowledge_import_columns',
  'knowledge_staged_units',
  'knowledge_import_regions',
  'knowledge_publications',
  'knowledge_index_generations',
  'knowledge_imports',
  'knowledge_uploads',
  'knowledge_source_versions',
  'knowledge_sources',
  'knowledge_mapping_templates',
  'knowledge_jobs',
  'capability_concepts',
  'measure_definitions',
  'storage_artifacts',
  'workspace_records',
  'realtime_job_feed',
  'outbox_events',
  'jobs',
] as const;

export interface DeleteWorkspaceResult {
  deleted: true;
  workspaceId: string;
  slug: string;
  name: string;
  storageCleanup: {
    deletedCount: number;
    failedKeys: string[];
  };
}

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  private async findByCreationKey(tx: AppDatabase, userId: string, key: string) {
    const [row] = await tx
      .select({
        id: workspaces.id,
        slug: workspaces.slug,
        name: workspaces.name,
        businessType: workspaces.businessType,
        role: memberships.role,
      })
      .from(workspaces)
      .innerJoin(
        memberships,
        and(eq(memberships.workspaceId, workspaces.id), eq(memberships.userId, userId)),
      )
      .where(and(eq(workspaces.createdByUserId, userId), eq(workspaces.creationKey, key)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Creates a workspace and its Owner membership in one transaction.
   * Idempotent per (creator, idempotencyKey): retries, double clicks and
   * concurrent submissions all return the same workspace.
   */
  async create(
    user: AuthContext,
    input: CreateWorkspaceInput,
    requestId?: string,
  ): Promise<{ workspace: WorkspaceSummary; created: boolean }> {
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (input.displayName?.trim()) {
      await this.users.setDisplayName(user.userId, input.displayName.trim().slice(0, 120));
    }

    let candidates: string[];
    if (input.slug) {
      const explicit = normalizeSlug(input.slug);
      if (!isUsableSlug(explicit)) {
        throw apiError(HttpStatus.BAD_REQUEST, 'invalid_slug', 'That workspace URL is not available');
      }
      candidates = [explicit];
    } else {
      candidates = slugCandidates(name);
    }

    for (const slug of candidates) {
      const workspaceId = randomUUID();
      const outcome = await this.database.withContext(
        { userId: user.userId, workspaceId },
        async (tx) => {
          const existing = await this.findByCreationKey(tx, user.userId, input.idempotencyKey);
          if (existing) return { kind: 'existing' as const, row: existing };

          const [inserted] = await tx
            .insert(workspaces)
            .values({
              id: workspaceId,
              slug,
              name,
              createdByUserId: user.userId,
              creationKey: input.idempotencyKey,
              businessType: input.businessType,
            })
            .onConflictDoNothing()
            .returning({
              id: workspaces.id,
              slug: workspaces.slug,
              name: workspaces.name,
              businessType: workspaces.businessType,
            });

          if (!inserted) {
            // Either a concurrent request with the same key won, or the slug is taken.
            const raced = await this.findByCreationKey(tx, user.userId, input.idempotencyKey);
            return raced ? { kind: 'existing' as const, row: raced } : { kind: 'slug_taken' as const };
          }

          await tx.insert(memberships).values({
            workspaceId,
            userId: user.userId,
            role: 'owner',
          });
          await tx
            .update(users)
            .set({ lastWorkspaceId: workspaceId, updatedAt: new Date() })
            .where(eq(users.id, user.userId));
          await this.audit.record(tx, {
            workspaceId,
            actorUserId: user.userId,
            action: 'workspace.created',
            targetType: 'workspace',
            targetId: workspaceId,
            metadata: { slug, businessType: input.businessType },
            requestId,
          });
          return { kind: 'created' as const, row: { ...inserted, role: 'owner' as const } };
        },
      );

      if (outcome.kind === 'slug_taken') continue;
      return {
        created: outcome.kind === 'created',
        workspace: {
          id: outcome.row.id,
          slug: outcome.row.slug,
          name: outcome.row.name,
          businessType: outcome.row.businessType ?? null,
          role: outcome.row.role as WorkspaceRole,
          joinedAt: new Date().toISOString(),
        },
      };
    }

    throw apiError(
      HttpStatus.CONFLICT,
      input.slug ? 'slug_taken' : 'slug_unavailable',
      input.slug ? 'That workspace URL is already taken' : 'Could not reserve a workspace URL; try another name',
    );
  }

  async listForUser(userId: string): Promise<{ workspaces: WorkspaceSummary[]; lastWorkspaceId: string | null }> {
    return this.database.withUserContext(userId, async (tx) => {
      const rows = await tx
        .select({
          id: workspaces.id,
          slug: workspaces.slug,
          name: workspaces.name,
          businessType: workspaces.businessType,
          role: memberships.role,
          joinedAt: memberships.createdAt,
        })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(eq(memberships.userId, userId))
        .orderBy(asc(workspaces.name));
      const [me] = await tx
        .select({ lastWorkspaceId: users.lastWorkspaceId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const list = rows.map((row) => ({
        ...row,
        role: row.role as WorkspaceRole,
        joinedAt: row.joinedAt.toISOString(),
      }));
      // Only report the last workspace if access still holds right now.
      const last = me?.lastWorkspaceId && list.some((w) => w.id === me.lastWorkspaceId) ? me.lastWorkspaceId : null;
      return { workspaces: list, lastWorkspaceId: last };
    });
  }

  /** Workspace context for the shell; also remembers it as the last workspace. */
  async context(user: AuthContext, access: WorkspaceAccess) {
    const joined = await this.database.withTenant(
      access.workspaceId,
      async (tx) => {
        await tx
          .update(users)
          .set({ lastWorkspaceId: access.workspaceId })
          .where(eq(users.id, user.userId));
        const [row] = await tx
          .select({
            createdAt: workspaces.createdAt,
            businessType: workspaces.businessType,
            joinedAt: memberships.createdAt,
          })
          .from(workspaces)
          .innerJoin(
            memberships,
            and(eq(memberships.workspaceId, workspaces.id), eq(memberships.userId, user.userId)),
          )
          .where(eq(workspaces.id, access.workspaceId))
          .limit(1);
        return row;
      },
      { userId: user.userId },
    );
    return {
      workspace: {
        id: access.workspaceId,
        slug: access.slug,
        name: access.name,
        businessType: joined?.businessType ?? null,
        createdAt: joined?.createdAt.toISOString() ?? null,
      },
      membership: { role: access.role, joinedAt: joined?.joinedAt.toISOString() ?? null },
      capabilities: capabilitiesFor(access.role),
      user: {
        id: user.userId,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName,
      },
    };
  }

  /** Renames the workspace and/or sets its business type (owner/admin). */
  async update(user: AuthContext, access: WorkspaceAccess, input: UpdateWorkspaceInput, requestId?: string) {
    const changes: { name?: string; businessType?: BusinessType; updatedAt: Date } = { updatedAt: new Date() };
    if (input.name !== undefined) changes.name = input.name.trim().replace(/\s+/g, ' ');
    if (input.businessType !== undefined) changes.businessType = input.businessType;
    return this.database.withTenant(
      access.workspaceId,
      async (tx) => {
        const [row] = await tx
          .update(workspaces)
          .set(changes)
          .where(eq(workspaces.id, access.workspaceId))
          .returning({
            id: workspaces.id,
            slug: workspaces.slug,
            name: workspaces.name,
            businessType: workspaces.businessType,
          });
        await this.audit.record(tx, {
          workspaceId: access.workspaceId,
          actorUserId: user.userId,
          action: 'workspace.updated',
          targetType: 'workspace',
          targetId: access.workspaceId,
          metadata: {
            fields: Object.keys(changes).filter((k) => k !== 'updatedAt').join(','),
            ...(input.businessType ? { businessType: input.businessType } : {}),
          },
          requestId,
        });
        return row;
      },
      { userId: user.userId },
    );
  }

  async listAuditEvents(access: WorkspaceAccess, userId: string) {
    return this.database.withTenant(
      access.workspaceId,
      async (tx) => {
        const rows = await tx
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.workspaceId, access.workspaceId))
          .orderBy(desc(auditEvents.createdAt))
          .limit(100);
        return rows.map((row) => ({
          id: row.id,
          action: row.action,
          actorUserId: row.actorUserId,
          targetType: row.targetType,
          targetId: row.targetId,
          metadata: row.metadata,
          createdAt: row.createdAt.toISOString(),
        }));
      },
      { userId },
    );
  }

  /**
   * Permanently deletes an organization workspace, clearing every dependent DB row
   * and purging all workspace objects from S3 / local private storage. Only an active
   * Owner who confirms the organization name or slug may perform this operation.
   */
  async deleteOrganization(
    user: AuthContext,
    access: WorkspaceAccess,
    confirm: string,
    requestId?: string,
  ): Promise<DeleteWorkspaceResult> {
    const normalizedConfirm = confirm.trim().toLowerCase();
    const matchesSlug = normalizedConfirm === access.slug.trim().toLowerCase();
    const matchesName = normalizedConfirm === access.name.trim().toLowerCase();
    if (!normalizedConfirm || (!matchesSlug && !matchesName)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'confirm_mismatch',
        `Enter "${access.name}" or "${access.slug}" to confirm permanent deletion.`,
      );
    }

    const { collectedKeys, deletedWorkspace } = await runWorkspaceMutation(
      this.database,
      access.workspaceId,
      user.userId,
      async (tx, actorRole) => {
        if (actorRole !== 'owner') {
          throw apiError(
            HttpStatus.FORBIDDEN,
            'insufficient_role',
            'Only the Workspace Owner can permanently delete this organization.',
          );
        }

        const tableListRes = await tx.execute(
          sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
        );
        const existingTables = new Set<string>(
          (tableListRes.rows as Array<{ tablename?: string }>)
            .map((r) => r.tablename)
            .filter((t): t is string => typeof t === 'string'),
        );

        const keys: string[] = [];
        for (const source of WORKSPACE_STORAGE_KEY_SOURCES) {
          if (!existingTables.has(source.table)) continue;
          const res = await tx.execute(
            sql`SELECT DISTINCT ${sql.raw(`"${source.column}"`)} AS object_key
                FROM ${sql.raw(`"${source.table}"`)}
                WHERE "workspace_id" = ${access.workspaceId}
                  AND ${sql.raw(`"${source.column}"`)} IS NOT NULL`,
          );
          for (const row of res.rows as Array<{ object_key?: string | null }>) {
            if (typeof row.object_key === 'string' && row.object_key.trim().length > 0) {
              keys.push(row.object_key);
            }
          }
        }

        if (existingTables.has('knowledge_sources')) {
          await tx.execute(
            sql`UPDATE "knowledge_sources" SET "active_version_id" = NULL WHERE "workspace_id" = ${access.workspaceId}`,
          );
        }

        for (const table of WORKSPACE_CLEANUP_TABLES) {
          if (!existingTables.has(table)) continue;
          await tx.execute(
            sql`DELETE FROM ${sql.raw(`"${table}"`)} WHERE "workspace_id" = ${access.workspaceId}`,
          );
        }

        const [deleted] = await tx
          .delete(workspaces)
          .where(eq(workspaces.id, access.workspaceId))
          .returning({
            id: workspaces.id,
            slug: workspaces.slug,
            name: workspaces.name,
          });

        if (!deleted) {
          throw apiError(HttpStatus.NOT_FOUND, 'workspace_not_found', 'Workspace not found');
        }

        return { collectedKeys: keys, deletedWorkspace: deleted };
      },
    );

    const storageCleanup = await this.storage.deleteWorkspaceData(
      access.workspaceId,
      collectedKeys,
    );
    if (storageCleanup.failedKeys.length > 0) {
      this.logger.warn(
        {
          workspaceId: access.workspaceId,
          failedCount: storageCleanup.failedKeys.length,
        },
        'Some S3 workspace objects could not be deleted during organization teardown',
      );
    }

    try {
      await this.database.withUserContext(user.userId, (tx) =>
        this.audit.record(tx, {
          workspaceId: null,
          actorUserId: user.userId,
          action: 'workspace.deleted',
          targetType: 'workspace',
          targetId: deletedWorkspace.id,
          metadata: {
            slug: deletedWorkspace.slug,
            name: deletedWorkspace.name,
            storageDeletedCount: storageCleanup.deletedCount,
            storageFailedCount: storageCleanup.failedKeys.length,
          },
          requestId,
        }),
      );
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : 'unknown', workspaceId: deletedWorkspace.id },
        'Global workspace.deleted audit record skipped',
      );
    }

    return {
      deleted: true,
      workspaceId: deletedWorkspace.id,
      slug: deletedWorkspace.slug,
      name: deletedWorkspace.name,
      storageCleanup,
    };
  }
}
