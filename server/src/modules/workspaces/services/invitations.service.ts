import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { randomToken, sha256 } from '../../../common/utils/crypto.util.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { applyDbContext, pgErrorOf } from '../../../infrastructure/database/rls/tenant-context.js';
import {
  memberships,
  users,
  workspaceInvitations,
  workspaces,
  type InvitableRole,
  type WorkspaceRole,
} from '../../../infrastructure/database/schema/core.schema.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { denyReason } from '../capabilities.js';
import type { WorkspaceAccess } from '../workspace.types.js';
import { AuditService } from './audit.service.js';
import { runWorkspaceMutation } from './workspace-mutation.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

type InvitationRow = typeof workspaceInvitations.$inferSelect;

function statusOf(row: Pick<InvitationRow, 'acceptedAt' | 'revokedAt' | 'expiresAt'>): InvitationStatus {
  if (row.acceptedAt) return 'accepted';
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt.getTime() <= Date.now()) return 'expired';
  return 'pending';
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local[0]}${'*'.repeat(Math.max(1, Math.min(local.length - 1, 6)))}@${domain}`;
}

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return EMAIL_RE.test(email) && email.length <= 254 ? email : null;
}

function toView(row: InvitationRow) {
  return {
    id: row.id,
    email: row.email,
    role: row.role as InvitableRole,
    status: statusOf(row),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  private get appOrigin(): string {
    return new URL(this.configService.get<string>('app.appOrigin', 'http://localhost:3000')).origin;
  }

  /**
   * Creates a single-use invitation bound to this workspace, one email address
   * and one role. Returns the plaintext link exactly once; only its hash is stored.
   */
  async create(
    access: WorkspaceAccess,
    actorUserId: string,
    input: { email: string; role: InvitableRole },
    requestId?: string,
  ) {
    const email = normalizeEmail(input.email);
    if (!email) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_email', 'Enter a valid email address');
    const ttlHours = this.configService.getOrThrow<AuthConfig>('auth').invitationTtlHours;
    const token = randomToken(32);

    const row = await runWorkspaceMutation(this.database, access.workspaceId, actorUserId, async (tx, actorRole) => {
      const denied = denyReason({ userId: actorUserId, role: actorRole }, null, { kind: 'invite', role: input.role });
      if (denied) {
        throw apiError(HttpStatus.FORBIDDEN, denied, 'Your role cannot send this invitation');
      }

      const [member] = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.workspaceId, access.workspaceId),
            sql`lower(${users.email}) = ${email}`,
            eq(users.emailVerified, true),
          ),
        )
        .limit(1);
      if (member) {
        throw apiError(HttpStatus.CONFLICT, 'already_member', 'That person is already a member');
      }

      // Re-inviting replaces the previous pending link (one open invitation per email).
      const [pending] = await tx
        .select()
        .from(workspaceInvitations)
        .where(
          and(
            eq(workspaceInvitations.workspaceId, access.workspaceId),
            eq(workspaceInvitations.email, email),
            isNull(workspaceInvitations.acceptedAt),
            isNull(workspaceInvitations.revokedAt),
          ),
        )
        .limit(1);
      if (pending) {
        const canReplace = !denyReason({ userId: actorUserId, role: actorRole }, null, {
          kind: 'revoke_invitation',
          role: pending.role as WorkspaceRole,
        });
        if (!canReplace) {
          throw apiError(HttpStatus.CONFLICT, 'invitation_pending', 'An invitation for this email is already pending');
        }
        await tx
          .update(workspaceInvitations)
          .set({ revokedAt: new Date(), revokedByUserId: actorUserId })
          .where(eq(workspaceInvitations.id, pending.id));
      }

      const [created] = await tx
        .insert(workspaceInvitations)
        .values({
          workspaceId: access.workspaceId,
          email,
          role: input.role,
          tokenHash: sha256(token),
          invitedByUserId: actorUserId,
          expiresAt: new Date(Date.now() + ttlHours * 3600_000),
        })
        .returning();
      await this.audit.record(tx, {
        workspaceId: access.workspaceId,
        actorUserId,
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: created.id,
        metadata: { role: input.role, replacedPrevious: Boolean(pending) },
        requestId,
      });
      return created;
    });

    return {
      invitation: toView(row),
      // Email delivery is not configured in this phase: the inviter copies this
      // link once. The token sits in the fragment so it never reaches server logs.
      delivery: 'link' as const,
      inviteUrl: `${this.appOrigin}/invite#token=${token}`,
    };
  }

  async list(access: WorkspaceAccess, actorUserId: string) {
    return this.database.withTenant(
      access.workspaceId,
      async (tx) => {
        const rows = await tx
          .select()
          .from(workspaceInvitations)
          .where(eq(workspaceInvitations.workspaceId, access.workspaceId))
          .orderBy(desc(workspaceInvitations.createdAt))
          .limit(100);
        return rows.map(toView);
      },
      { userId: actorUserId },
    );
  }

  async revoke(access: WorkspaceAccess, actorUserId: string, invitationId: string, requestId?: string) {
    return runWorkspaceMutation(this.database, access.workspaceId, actorUserId, async (tx, actorRole) => {
      const [row] = await tx
        .select()
        .from(workspaceInvitations)
        .where(
          and(eq(workspaceInvitations.id, invitationId), eq(workspaceInvitations.workspaceId, access.workspaceId)),
        )
        .for('update')
        .limit(1);
      if (!row) throw apiError(HttpStatus.NOT_FOUND, 'invitation_not_found', 'Invitation not found');
      const denied = denyReason({ userId: actorUserId, role: actorRole }, null, {
        kind: 'revoke_invitation',
        role: row.role as WorkspaceRole,
      });
      if (denied) throw apiError(HttpStatus.FORBIDDEN, denied, 'Your role cannot revoke this invitation');
      if (row.acceptedAt || row.revokedAt) {
        throw apiError(HttpStatus.CONFLICT, 'invitation_closed', 'This invitation is no longer pending');
      }
      const [updated] = await tx
        .update(workspaceInvitations)
        .set({ revokedAt: new Date(), revokedByUserId: actorUserId })
        .where(eq(workspaceInvitations.id, row.id))
        .returning();
      await this.audit.record(tx, {
        workspaceId: access.workspaceId,
        actorUserId,
        action: 'invitation.revoked',
        targetType: 'invitation',
        targetId: row.id,
        metadata: { role: row.role },
        requestId,
      });
      return toView(updated);
    });
  }

  /** Public, read-only: opening a link never consumes it. */
  async preview(token: string) {
    if (!TOKEN_RE.test(token)) {
      throw apiError(HttpStatus.NOT_FOUND, 'invitation_invalid', 'This invitation link is not valid');
    }
    const tokenHash = sha256(token);
    const row = await this.database.withContext({ invitationTokenHash: tokenHash }, async (tx) => {
      const [found] = await tx
        .select({
          invitation: workspaceInvitations,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
        })
        .from(workspaceInvitations)
        .leftJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
        .where(eq(workspaceInvitations.tokenHash, tokenHash))
        .limit(1);
      return found ?? null;
    });
    if (!row) throw apiError(HttpStatus.NOT_FOUND, 'invitation_invalid', 'This invitation link is not valid');
    const status = statusOf(row.invitation);
    return {
      status,
      role: row.invitation.role as InvitableRole,
      emailHint: maskEmail(row.invitation.email),
      expiresAt: row.invitation.expiresAt.toISOString(),
      workspace:
        status === 'pending' && row.workspaceName && row.workspaceSlug
          ? { name: row.workspaceName, slug: row.workspaceSlug }
          : null,
    };
  }

  /** Pending invitations addressed to the caller's verified email. */
  async listForUser(user: AuthContext) {
    if (!user.emailVerified || !user.email) return [];
    return this.database.withContext({ userId: user.userId, verifiedEmail: user.email }, async (tx) => {
      const rows = await tx
        .select({
          id: workspaceInvitations.id,
          role: workspaceInvitations.role,
          expiresAt: workspaceInvitations.expiresAt,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
        })
        .from(workspaceInvitations)
        .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
        .where(
          and(
            eq(workspaceInvitations.email, user.email!),
            isNull(workspaceInvitations.acceptedAt),
            isNull(workspaceInvitations.revokedAt),
            gt(workspaceInvitations.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(workspaceInvitations.createdAt));
      return rows.map((row) => ({
        id: row.id,
        role: row.role as InvitableRole,
        expiresAt: row.expiresAt.toISOString(),
        workspace: { name: row.workspaceName, slug: row.workspaceSlug },
      }));
    });
  }

  /**
   * Consumes the invitation and creates the membership atomically. Accepting
   * twice (retry, double click) by the same person is idempotent; it never
   * creates a workspace.
   */
  async accept(
    user: AuthContext,
    input: { token?: string; invitationId?: string },
    requestId?: string,
  ) {
    const byToken = typeof input.token === 'string';
    if (byToken && !TOKEN_RE.test(input.token!)) {
      throw apiError(HttpStatus.NOT_FOUND, 'invitation_invalid', 'This invitation link is not valid');
    }
    const tokenHash = byToken ? sha256(input.token!) : undefined;
    const verifiedEmail = user.emailVerified && user.email ? user.email : undefined;
    if (!byToken && !verifiedEmail) {
      throw apiError(HttpStatus.FORBIDDEN, 'email_unverified', 'Verify your email address first');
    }

    try {
      return await this.database.withContext(
        { userId: user.userId, invitationTokenHash: tokenHash, verifiedEmail },
        async (tx) => {
          const [located] = await tx
            .select({ id: workspaceInvitations.id, workspaceId: workspaceInvitations.workspaceId })
            .from(workspaceInvitations)
            .where(
              byToken
                ? eq(workspaceInvitations.tokenHash, tokenHash!)
                : and(
                    eq(workspaceInvitations.id, input.invitationId!),
                    eq(workspaceInvitations.email, verifiedEmail!),
                  ),
            )
            .limit(1);
          if (!located) {
            throw apiError(HttpStatus.NOT_FOUND, 'invitation_invalid', 'This invitation link is not valid');
          }

          // From here on the invitation's workspace is the tenant of this transaction.
          await applyDbContext(tx, { workspaceId: located.workspaceId });
          await tx
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(eq(workspaces.id, located.workspaceId))
            .for('update');
          const [invitation] = await tx
            .select()
            .from(workspaceInvitations)
            .where(eq(workspaceInvitations.id, located.id))
            .for('update')
            .limit(1);
          const [workspace] = await tx
            .select({ id: workspaces.id, slug: workspaces.slug, name: workspaces.name })
            .from(workspaces)
            .where(eq(workspaces.id, located.workspaceId))
            .limit(1);
          if (!invitation || !workspace) {
            throw apiError(HttpStatus.NOT_FOUND, 'invitation_invalid', 'This invitation link is not valid');
          }

          if (invitation.acceptedAt) {
            if (invitation.acceptedByUserId === user.userId) {
              return { workspace, role: invitation.role as WorkspaceRole, alreadyAccepted: true };
            }
            throw apiError(HttpStatus.GONE, 'invitation_used', 'This invitation has already been used');
          }
          if (invitation.revokedAt) {
            throw apiError(HttpStatus.GONE, 'invitation_revoked', 'This invitation was revoked');
          }
          if (invitation.expiresAt.getTime() <= Date.now()) {
            throw apiError(HttpStatus.GONE, 'invitation_expired', 'This invitation has expired');
          }
          if (!user.emailVerified || !user.email) {
            throw apiError(
              HttpStatus.FORBIDDEN,
              'email_unverified',
              'Verify your email address with the sign-in provider, then try again',
            );
          }
          if (user.email !== invitation.email) {
            throw apiError(
              HttpStatus.FORBIDDEN,
              'invitation_email_mismatch',
              'This invitation was sent to a different email address',
            );
          }

          const [existing] = await tx
            .select({ role: memberships.role })
            .from(memberships)
            .where(and(eq(memberships.workspaceId, invitation.workspaceId), eq(memberships.userId, user.userId)))
            .limit(1);
          if (existing) {
            throw apiError(HttpStatus.CONFLICT, 'already_member', 'You are already a member of this workspace');
          }

          await tx.insert(memberships).values({
            workspaceId: invitation.workspaceId,
            userId: user.userId,
            role: invitation.role as WorkspaceRole,
            invitedByUserId: invitation.invitedByUserId,
          });
          const [consumed] = await tx
            .update(workspaceInvitations)
            .set({ acceptedAt: new Date(), acceptedByUserId: user.userId })
            .where(
              and(
                eq(workspaceInvitations.id, invitation.id),
                isNull(workspaceInvitations.acceptedAt),
                isNull(workspaceInvitations.revokedAt),
              ),
            )
            .returning({ id: workspaceInvitations.id });
          if (!consumed) {
            throw apiError(HttpStatus.GONE, 'invitation_used', 'This invitation has already been used');
          }
          await tx
            .update(users)
            .set({ lastWorkspaceId: invitation.workspaceId })
            .where(eq(users.id, user.userId));
          await this.audit.record(tx, {
            workspaceId: invitation.workspaceId,
            actorUserId: user.userId,
            action: 'invitation.accepted',
            targetType: 'invitation',
            targetId: invitation.id,
            metadata: { role: invitation.role },
            requestId,
          });
          return { workspace, role: invitation.role as WorkspaceRole, alreadyAccepted: false };
        },
      );
    } catch (error) {
      if (pgErrorOf(error).code === '23505') {
        throw apiError(HttpStatus.CONFLICT, 'already_member', 'You are already a member of this workspace');
      }
      throw error;
    }
  }
}
