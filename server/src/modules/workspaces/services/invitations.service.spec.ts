import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { configureApp, createFastifyAdapter } from '../../../app.setup.js';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter.js';
import { AccessPolicyGuard } from '../../../common/guards/access-policy.guard.js';
import { sha256 } from '../../../common/utils/crypto.util.js';
import { MailService } from '../../../infrastructure/mail/mail.service.js';
import { SessionService } from '../../identity/services/session.service.js';
import { InvitationsController } from '../controllers/invitations.controller.js';
import { AuditService } from './audit.service.js';
import { InvitationsService } from './invitations.service.js';
import { WorkspaceAccessService } from './workspace-access.service.js';

function createConfig(nodeEnv: 'test' | 'development' | 'production' = 'test') {
  return new ConfigService({
    app: { nodeEnv, appOrigin: 'http://localhost:3000' },
    auth: {
      sessionSecret: 'test-session-secret-0123456789abcdef',
      invitationTtlHours: 168,
    },
    mail: {
      provider: 'console',
      from: 'ProxiPilot <noreply@proxipilot.local>',
      smtpHost: undefined,
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: undefined,
      smtpPass: undefined,
    },
  });
}

describe('InvitationsService & MailService (Cognito-verified flow)', () => {
  it('MailService fails closed in production without SMTP and isolates test outbox to NODE_ENV=test', async () => {
    const prodMail = new MailService(createConfig('production'));
    await expect(
      prodMail.sendWorkspaceInvitation({
        to: 'member@acme.test',
        workspaceName: 'Acme Corp',
        role: 'member',
        inviterName: 'Owner',
        inviterEmail: 'owner@acme.test',
        inviteUrl: 'http://localhost:3000/invite#token=' + 'a'.repeat(43),
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    ).rejects.toMatchObject({ code: 'mail_unavailable' });
    expect(prodMail.getTestOutbox()).toEqual([]);

    const testMail = new MailService(createConfig('test'));
    const res = await testMail.sendWorkspaceInvitation({
      to: 'member@acme.test',
      workspaceName: '<script>alert(1)</script>',
      role: 'member',
      inviterName: 'Owner',
      inviterEmail: 'owner@acme.test',
      inviteUrl: 'http://localhost:3000/invite#token=' + 'a'.repeat(43),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    expect(res.delivery).toBe('dev_log');
    expect(testMail.getTestOutbox('member@acme.test')).toHaveLength(1);
    expect(testMail.getTestOutbox('other@acme.test')).toHaveLength(0);
  });

  it('hides workspace/email on unverified preview, blocks mismatched/unverified callers, and joins matching Cognito-verified caller', async () => {
    const token = 'A'.repeat(43);
    const tokenHash = sha256(token);
    const invId = '11111111-1111-4111-8111-111111111111';
    const wsId = '22222222-2222-4222-8222-222222222222';
    const invitedEmail = 'colleague@gmail.com';

    const row: Record<string, unknown> = {
      id: invId,
      workspaceId: wsId,
      email: invitedEmail,
      role: 'member',
      tokenHash,
      invitedByUserId: '33333333-3333-4333-8333-333333333333',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
      otpHash: null,
      otpExpiresAt: null,
      otpAttempts: 0,
      otpSentAt: null,
      otpVerifiedAt: null,
      lastSentAt: new Date(),
      deliveryChannel: 'dev_log',
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
      revokedByUserId: null,
    };

    const makeTx = () => {
      let currentTable = '';
      let isPreviewJoinSelect = false;
      const tx = {
        execute: vi.fn(async () => ({ rows: [] })),
        select: vi.fn((projection?: Record<string, unknown>) => {
          isPreviewJoinSelect = Boolean(projection && 'invitation' in projection);
          const chain = {
            from: vi.fn((table: unknown) => {
              const name = (table as Record<symbol, string>)[Symbol.for('drizzle:Name')] ?? '';
              currentTable = name;
              return chain;
            }),
            leftJoin: vi.fn(() => chain),
            where: vi.fn(() => chain),
            for: vi.fn(() => chain),
            limit: vi.fn(async () => {
              if (currentTable === 'workspaces') {
                return [{ id: wsId, name: 'Secure Workspace', slug: 'secure-ws' }];
              }
              if (currentTable === 'memberships') {
                return [];
              }
              if (isPreviewJoinSelect) {
                return [
                  {
                    invitation: { ...row },
                    workspaceName: 'Secure Workspace',
                    workspaceSlug: 'secure-ws',
                  },
                ];
              }
              return [{ ...row }];
            }),
          };
          return chain;
        }),
        update: vi.fn(() => ({
          set: vi.fn((values: Record<string, unknown>) => ({
            where: vi.fn(() => {
              Object.assign(row, values);
              const returning = async () => [{ ...row }];
              return { returning };
            }),
          })),
        })),
        insert: vi.fn(() => ({
          values: vi.fn(async () => undefined),
        })),
      };
      return tx;
    };

    const database = {
      withContext: vi.fn(async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(makeTx())),
      withTenant: vi.fn(async (_ws: string, fn: (tx: unknown) => Promise<unknown>) => fn(makeTx())),
    };

    const mail = new MailService(createConfig('test'));
    const svc = new InvitationsService(
      database as never,
      new AuditService(),
      createConfig('test'),
      mail,
    );

    // 1. Pending preview exposes organization/role/invitedEmail so the UI can lock the field,
    //    while verifiedEmail stays null until the caller signs in as the invited recipient.
    const anonPreview = await svc.preview(token, null);
    expect(anonPreview).toMatchObject({
      status: 'pending',
      workspace: { name: 'Secure Workspace', slug: 'secure-ws' },
      role: 'member',
      invitedEmail,
      verifiedEmail: null,
    });

    // 2. Unverified or mismatched caller cannot accept even with the valid token
    const unverifiedCaller = {
      sessionId: 'sess-unv',
      userId: '44444444-4444-4444-8444-444444444441',
      issuer: 'https://issuer.test',
      email: invitedEmail,
      emailVerified: false,
      displayName: 'Unverified',
      remember: false,
      idleExpiresAt: new Date(Date.now() + 3600_000),
      absoluteExpiresAt: new Date(Date.now() + 3600_000),
    };
    await expect(svc.accept(unverifiedCaller, { token })).rejects.toMatchObject({
      code: 'email_unverified',
    });

    const wrongCaller = { ...unverifiedCaller, email: 'attacker@gmail.com', emailVerified: true };
    await expect(svc.accept(wrongCaller, { token })).rejects.toMatchObject({
      code: 'invitation_email_mismatch',
    });

    // 3. Cognito/Google-verified recipient sees details and joins automatically without a second app OTP
    const colleagueCtx = {
      ...unverifiedCaller,
      userId: '44444444-4444-4444-8444-444444444444',
      emailVerified: true,
      displayName: 'Colleague',
    };
    const verifiedPreview = await svc.preview(token, colleagueCtx);
    expect(verifiedPreview.workspace).toEqual({ name: 'Secure Workspace', slug: 'secure-ws' });
    expect(verifiedPreview.verifiedEmail).toBe(invitedEmail);
    expect(verifiedPreview.callerSession.matchesInvitedEmail).toBe(true);

    const accepted = await svc.accept(colleagueCtx, { token });
    expect(accepted.workspace.slug).toBe('secure-ws');
    expect(accepted.role).toBe('member');
    expect(accepted.alreadyAccepted).toBe(false);

    // 4. Once consumed, preview hides workspace/role/email from anonymous callers
    const consumedPreview = await svc.preview(token, null);
    expect(consumedPreview).toMatchObject({
      status: 'accepted',
      workspace: null,
      role: null,
      invitedEmail: null,
      verifiedEmail: null,
    });
  });

  it('allows unauthenticated HTTP POST /invitations/preview without throwing 500 CurrentUser error', async () => {
    const token = 'B'.repeat(43);
    const config = new ConfigService({
      app: {
        nodeEnv: 'test',
        appOrigin: 'http://localhost:3000',
        apiPublicOrigin: 'http://localhost:4000',
        globalPrefix: 'api',
        apiDefaultVersion: '1',
        corsOrigins: ['http://localhost:3000'],
        swaggerEnabled: false,
      },
      auth: {
        sessionSecret: 'test-session-secret-0123456789abcdef',
        invitationTtlHours: 168,
      },
      storage: { uploadMaxBytes: 10_485_760 },
    });

    const invitationsMock = {
      preview: vi.fn(async () => ({
        status: 'pending',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        role: null,
        invitedEmail: null,
        verifiedEmail: null,
        workspace: null,
        callerSession: { signedIn: false, email: null, emailVerified: false, matchesInvitedEmail: false },
      })),
      accept: vi.fn(),
    };

    const sessionsMock = {
      readToken: () => null,
      hasSessionCookie: () => false,
      resolve: async () => null,
      verifyCsrf: () => false,
      clearCookie: () => undefined,
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [InvitationsController],
      providers: [
        Reflector,
        { provide: ConfigService, useValue: config },
        { provide: InvitationsService, useValue: invitationsMock },
        { provide: SessionService, useValue: sessionsMock },
        { provide: WorkspaceAccessService, useValue: { resolve: async () => null } },
        { provide: APP_GUARD, useClass: AccessPolicyGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
      ],
    }).compile();

    const app = moduleRef.createNestApplication<NestFastifyApplication>(createFastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    try {
      const previewRes = await app.inject({
        method: 'POST',
        url: '/api/v1/invitations/preview',
        payload: { token },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.json()).toMatchObject({ status: 'pending', workspace: null });
      expect(invitationsMock.preview).toHaveBeenCalledWith(token, null);

      const unauthAccept = await app.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { origin: 'http://localhost:3000' },
        payload: { token },
      });
      expect(unauthAccept.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
