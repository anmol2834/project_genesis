import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { randomToken, safeEqual, sha256 } from '../../../common/utils/crypto.util.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import {
  applyDbContext,
  pgErrorOf,
  type AppDatabase,
} from '../../../infrastructure/database/rls/tenant-context.js';
import {
  memberships,
  users,
  workspaceInvitations,
  workspaces,
  type InvitableRole,
  type WorkspaceRole,
} from '../../../infrastructure/database/schema/core.schema.js';
import { MailService, type MailDeliveryChannel } from '../../../infrastructure/mail/mail.service.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { denyReason } from '../capabilities.js';
import type { WorkspaceAccess } from '../workspace.types.js';
import { AuditService } from './audit.service.js';
import { runWorkspaceMutation } from './workspace-mutation.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const INVITE_RESEND_COOLDOWN_MS = 30_000;

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

type InvitationRow = typeof workspaceInvitations.$inferSelect;

function statusOf(row: Pick<InvitationRow, 'acceptedAt' | 'revokedAt' | 'expiresAt'>): InvitationStatus {
  if (row.acceptedAt) return 'accepted';
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt.getTime() <= Date.now()) return 'expired';
  return 'pending';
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
    lastSentAt: row.lastSentAt.toISOString(),
    deliveryChannel: (row.deliveryChannel === 'dev_log' ? 'dev_log' : 'email') as MailDeliveryChannel,
  };
}

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(MailService) private readonly mail: MailService,
  ) {}

  private get appOrigin(): string {
    return new URL(this.configService.get<string>('app.appOrigin', 'http://localhost:3000')).origin;
  }

  private get authCfg(): AuthConfig {
    return this.configService.getOrThrow<AuthConfig>('auth');
  }

  private async loadActorAndWorkspace(
    tx: AppDatabase,
    workspaceId: string,
    actorUserId: string,
  ): Promise<{ workspaceName: string; inviterName: string | null; inviterEmail: string | null }> {
    const [ws] = await tx
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    const [actor] = await tx
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(eq(users.id, actorUserId))
      .limit(1);
    return {
      workspaceName: ws?.name ?? 'Workspace',
      inviterName: actor?.displayName ?? null,
      inviterEmail: actor?.email ?? null,
    };
  }

  /**
   * Creates a single-use invitation bound to this workspace, one email address
   * and one role, and dispatches the verification link directly to the email
   * recipient via MailService. The secret token is never returned in the API
   * response; acceptance requires verified identity matching via Cognito/Google.
   */
  async create(
    access: WorkspaceAccess,
    actorUserId: string,
    input: { email: string; role: InvitableRole },
    requestId?: string,
  ) {
    const email = normalizeEmail(input.email);
    if (!email) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_email', 'Enter a valid email address');
    const ttlHours = this.authCfg.invitationTtlHours;
    const token = randomToken(32);
    const expectedChannel: MailDeliveryChannel = this.mail.isSmtpActive ? 'email' : 'dev_log';

    const result = await runWorkspaceMutation(
      this.database,
      access.workspaceId,
      actorUserId,
      async (tx, actorRole) => {
        const denied = denyReason(
          { userId: actorUserId, role: actorRole },
          null,
          { kind: 'invite', role: input.role },
        );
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

        // Re-inviting replaces any previous pending link (one open invitation per email).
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
          const canReplace = !denyReason(
            { userId: actorUserId, role: actorRole },
            null,
            { kind: 'revoke_invitation', role: pending.role as WorkspaceRole },
          );
          if (!canReplace) {
            throw apiError(
              HttpStatus.CONFLICT,
              'invitation_pending',
              'An invitation for this email is already pending',
            );
          }
          await tx
            .update(workspaceInvitations)
            .set({ revokedAt: new Date(), revokedByUserId: actorUserId, otpHash: null })
            .where(eq(workspaceInvitations.id, pending.id));
        }

        const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
        const now = new Date();
        const [created] = await tx
          .insert(workspaceInvitations)
          .values({
            workspaceId: access.workspaceId,
            email,
            role: input.role,
            tokenHash: sha256(token),
            invitedByUserId: actorUserId,
            expiresAt,
            lastSentAt: now,
            deliveryChannel: expectedChannel,
          })
          .returning();

        const info = await this.loadActorAndWorkspace(tx, access.workspaceId, actorUserId);
        const mailResult = await this.mail.sendWorkspaceInvitation({
          to: email,
          workspaceName: info.workspaceName,
          role: input.role,
          inviterName: info.inviterName,
          inviterEmail: info.inviterEmail,
          inviteUrl: `${this.appOrigin}/invite#token=${token}`,
          expiresAt,
        });

        await this.audit.record(tx, {
          workspaceId: access.workspaceId,
          actorUserId,
          action: 'invitation.created',
          targetType: 'invitation',
          targetId: created.id,
          metadata: {
            role: input.role,
            replacedPrevious: Boolean(pending),
            deliveryChannel: mailResult.delivery,
          },
          requestId,
        });
        return { row: created, delivery: mailResult.delivery };
      },
    );

    return {
      invitation: toView(result.row),
      delivery: result.delivery,
    };
  }

  /**
   * Rotates the single-use token (invalidating any old link) and emails a fresh
   * verification link directly to the invited recipient's inbox.
   */
  async resend(
    access: WorkspaceAccess,
    actorUserId: string,
    invitationId: string,
    requestId?: string,
  ) {
    const ttlHours = this.authCfg.invitationTtlHours;
    const token = randomToken(32);
    const expectedChannel: MailDeliveryChannel = this.mail.isSmtpActive ? 'email' : 'dev_log';

    const result = await runWorkspaceMutation(
      this.database,
      access.workspaceId,
      actorUserId,
      async (tx, actorRole) => {
        const [row] = await tx
          .select()
          .from(workspaceInvitations)
          .where(
            and(
              eq(workspaceInvitations.id, invitationId),
              eq(workspaceInvitations.workspaceId, access.workspaceId),
            ),
          )
          .for('update')
          .limit(1);
        if (!row) throw apiError(HttpStatus.NOT_FOUND, 'invitation_not_found', 'Invitation not found');

        const denied = denyReason(
          { userId: actorUserId, role: actorRole },
          null,
          { kind: 'revoke_invitation', role: row.role as WorkspaceRole },
        );
        if (denied) throw apiError(HttpStatus.FORBIDDEN, denied, 'Your role cannot resend this invitation');
        if (row.acceptedAt || row.revokedAt) {
          throw apiError(HttpStatus.CONFLICT, 'invitation_closed', 'This invitation is no longer pending');
        }

        const elapsedMs = Date.now() - row.lastSentAt.getTime();
        if (elapsedMs < INVITE_RESEND_COOLDOWN_MS) {
          const waitSec = Math.max(1, Math.ceil((INVITE_RESEND_COOLDOWN_MS - elapsedMs) / 1000));
          throw apiError(
            HttpStatus.TOO_MANY_REQUESTS,
            'resend_cooldown',
            `Please wait ${waitSec}s before resending this verification email`,
          );
        }

        const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
        const now = new Date();
        const [updated] = await tx
          .update(workspaceInvitations)
          .set({
            tokenHash: sha256(token),
            expiresAt,
            otpHash: null,
            otpExpiresAt: null,
            otpAttempts: 0,
            otpSentAt: null,
            otpVerifiedAt: null,
            lastSentAt: now,
            deliveryChannel: expectedChannel,
          })
          .where(eq(workspaceInvitations.id, row.id))
          .returning();

        const info = await this.loadActorAndWorkspace(tx, access.workspaceId, actorUserId);
        const mailResult = await this.mail.sendWorkspaceInvitation({
          to: row.email,
          workspaceName: info.workspaceName,
          role: row.role as InvitableRole,
          inviterName: info.inviterName,
          inviterEmail: info.inviterEmail,
          inviteUrl: `${this.appOrigin}/invite#token=${token}`,
          expiresAt,
        });

        await this.audit.record(tx, {
          workspaceId: access.workspaceId,
          actorUserId,
          action: 'invitation.resent',
          targetType: 'invitation',
          targetId: row.id,
          metadata: { role: row.role, deliveryChannel: mailResult.delivery },
          requestId,
        });
        return { row: updated, delivery: mailResult.delivery };
      },
    );

    return {
      invitation: toView(result.row),
      delivery: result.delivery,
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
        .set({ revokedAt: new Date(), revokedByUserId: actorUserId, otpHash: null })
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

  /**
   * Read-only invitation inspection. Unverified link holders only learn status
   * and expiry — workspace details and target email are withheld until the
   * caller proves ownership of the invited email via Cognito or Google sign-in.
   */
  async preview(token: string, caller?: AuthContext | null) {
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
    const callerMatchesEmail = Boolean(
      caller?.emailVerified && caller.email && safeEqual(caller.email, row.invitation.email),
    );
    const isPending = status === 'pending';

    return {
      status,
      expiresAt: row.invitation.expiresAt.toISOString(),
      role: isPending ? (row.invitation.role as InvitableRole) : null,
      invitedEmail: isPending ? row.invitation.email : null,
      verifiedEmail: isPending && callerMatchesEmail ? row.invitation.email : null,
      workspace:
        isPending && row.workspaceName && row.workspaceSlug
          ? { name: row.workspaceName, slug: row.workspaceSlug }
          : null,
      callerSession: caller
        ? {
            signedIn: true,
            email: caller.email,
            emailVerified: caller.emailVerified,
            matchesInvitedEmail: callerMatchesEmail,
          }
        : {
            signedIn: false,
            email: null,
            emailVerified: false,
            matchesInvitedEmail: false,
          },
    };
  }

  /** Pending invitations addressed to the caller's Cognito/Google-verified email. */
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
   * Consumes the invitation and creates the membership atomically ONLY when
   * caller holds a server-verified Cognito/Google session whose verified email
   * matches invitation.email.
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
            if (invitation.acceptedByUserId === user.userId && user.emailVerified) {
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
          if (!safeEqual(user.email, invitation.email)) {
            throw apiError(
              HttpStatus.FORBIDDEN,
              'invitation_email_mismatch',
              'This invitation was sent to a different email address',
            );
          }

          const [existing] = await tx
            .select({ role: memberships.role })
            .from(memberships)
            .where(
              and(
                eq(memberships.workspaceId, invitation.workspaceId),
                eq(memberships.userId, user.userId),
              ),
            )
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
            .set({
              acceptedAt: new Date(),
              acceptedByUserId: user.userId,
              otpHash: null,
            })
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
