import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { configureApp, createFastifyAdapter } from '../../../app.setup.js';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter.js';
import { AccessPolicyGuard } from '../../../common/guards/access-policy.guard.js';
import { startOidcTestIssuer } from '../../../../test/support/oidc-test-issuer.mjs';
import { WorkspaceAccessService } from '../../workspaces/services/workspace-access.service.js';
import { CognitoPasswordService } from '../services/cognito-password.service.js';
import { IdTokenVerifier } from '../services/id-token-verifier.service.js';
import { SessionService } from '../services/session.service.js';
import { SignInService } from '../services/sign-in.service.js';
import { PasswordAuthController } from './password-auth.controller.js';

function createAuthConfig(opts: {
  issuerUrl: string;
  cognitoApiEndpoint: string;
  clientId: string;
  clientSecret: string;
  cognitoUsernameMode?: 'email' | 'alias';
}) {
  return new ConfigService({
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
      oidcEnabled: true,
      oidcIssuerUrl: opts.issuerUrl,
      oidcClientId: opts.clientId,
      oidcClientSecret: opts.clientSecret,
      passwordAuthEnabled: true,
      cognitoApiEndpoint: opts.cognitoApiEndpoint,
      passwordMinLength: 8,
      cognitoPasswordFlow: 'srp',
      cognitoUsernameMode: opts.cognitoUsernameMode,
      challengeCookieName: 'proxipilot_challenge',
      mfaCookieName: 'proxipilot_mfa',
      sessionSecret: 'test-session-secret-0123456789abcdef',
      secureCookies: false,
    },
    storage: { uploadMaxBytes: 10_485_760 },
  });
}

async function createTestApp(config: ConfigService) {
  const sessionsMock = {
    readToken: () => null,
    hasSessionCookie: () => false,
    resolve: async () => null,
    verifyCsrf: () => true,
    clearCookie: () => undefined,
  };
  const signInMock = {
    complete: vi.fn(async () => ({ userId: '00000000-0000-4000-8000-000000000001' })),
  };
  const idTokenMock = {
    verify: vi.fn(async () => ({
      issuer: 'https://issuer.test',
      subject: 'sub-1',
      email: 'alice@example.test',
      emailVerified: true,
      displayName: 'Alice',
    })),
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [PasswordAuthController],
    providers: [
      Reflector,
      { provide: ConfigService, useValue: config },
      CognitoPasswordService,
      { provide: IdTokenVerifier, useValue: idTokenMock },
      { provide: SignInService, useValue: signInMock },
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
  return app;
}

describe('PasswordAuthController & CognitoPasswordService', () => {
  let issuer: Awaited<ReturnType<typeof startOidcTestIssuer>>;

  beforeAll(async () => {
    issuer = await startOidcTestIssuer();
  });

  afterAll(async () => {
    await issuer.close();
  });

  it('awaits ResendConfirmationCode before 403 confirmation_required on unconfirmed login in alias mode', async () => {
    issuer.setCognitoAliasPool(true);
    const config = createAuthConfig({
      issuerUrl: issuer.issuer,
      cognitoApiEndpoint: issuer.cognitoEndpoint,
      clientId: issuer.clientId,
      clientSecret: issuer.clientSecret,
      cognitoUsernameMode: 'alias',
    });
    const app = await createTestApp(config);
    try {
      const email = 'unconfirmed-login@acme.test';
      const signupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/signup',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, password: 'Correct-Horse-9' },
      });
      expect(signupRes.statusCode).toBe(200);
      expect(signupRes.json()).toEqual({ status: 'confirmation_required', delivery: 'u***@acme.test' });
      const initialCode = issuer.cognitoCode(email);
      expect(initialCode).toBeTruthy();

      // Unconfirmed user submits email + password on Sign in -> fresh code MUST already be rotated BEFORE 403 returns.
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/login',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, password: 'Correct-Horse-9' },
      });
      expect(loginRes.statusCode).toBe(403);
      expect(loginRes.json()).toMatchObject({
        code: 'confirmation_required',
        message: 'Verify your email to finish signing up. We sent a fresh verification code to your email.',
      });
      const freshCodeOnLogin = issuer.cognitoCode(email);
      expect(freshCodeOnLogin).toBeTruthy();
      expect(freshCodeOnLogin).not.toBe(initialCode);

      // Confirming with that automatically sent code succeeds immediately without needing Resend.
      const confirmRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/confirm',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, code: freshCodeOnLogin },
      });
      expect(confirmRes.statusCode).toBe(200);
      expect(confirmRes.json()).toEqual({ status: 'confirmed' });
    } finally {
      issuer.setCognitoAliasPool(false);
      await app.close();
    }
  });

  it('auto-detects alias-mode generated usernames on cold start without prior SignUp', async () => {
    issuer.setCognitoAliasPool(true);
    const seedApp = await createTestApp(
      createAuthConfig({
        issuerUrl: issuer.issuer,
        cognitoApiEndpoint: issuer.cognitoEndpoint,
        clientId: issuer.clientId,
        clientSecret: issuer.clientSecret,
        cognitoUsernameMode: 'alias',
      }),
    );
    const email = 'coldstart-alias@acme.test';
    try {
      await seedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/password/signup',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, password: 'Correct-Horse-9' },
      });
    } finally {
      await seedApp.close();
    }

    // Fresh process instance where cognitoUsernameMode is unset (undefined) and no SignUp ran yet.
    const freshApp = await createTestApp(
      createAuthConfig({
        issuerUrl: issuer.issuer,
        cognitoApiEndpoint: issuer.cognitoEndpoint,
        clientId: issuer.clientId,
        clientSecret: issuer.clientSecret,
        cognitoUsernameMode: undefined,
      }),
    );
    try {
      const codeBeforeLogin = issuer.cognitoCode(email);
      const loginRes = await freshApp.inject({
        method: 'POST',
        url: '/api/v1/auth/password/login',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, password: 'Correct-Horse-9' },
      });
      expect(loginRes.statusCode).toBe(403);
      expect(loginRes.json().code).toBe('confirmation_required');
      const codeAfterLogin = issuer.cognitoCode(email);
      expect(codeAfterLogin).not.toBe(codeBeforeLogin);

      const confirmRes = await freshApp.inject({
        method: 'POST',
        url: '/api/v1/auth/password/confirm',
        headers: { origin: 'http://localhost:3000' },
        payload: { email, code: codeAfterLogin },
      });
      expect(confirmRes.statusCode).toBe(200);
    } finally {
      issuer.setCognitoAliasPool(false);
      await freshApp.close();
    }
  });

  it('automatically triggers ResendConfirmationCode on SignUp when Cognito omits CodeDeliveryDetails, and surfaces 429/502 honestly', async () => {
    let omitCodeDeliveryOnSignUp = true;
    let resendBehavior: 'ok' | 'limit' | 'delivery_fail' = 'ok';
    const ops: string[] = [];

    const mockCognito = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const op = String(req.headers['x-amz-target'] ?? '').split('.').pop() ?? '';
        ops.push(op);
        const fail = (status: number, type: string, message: string) => {
          res.writeHead(status, { 'content-type': 'application/x-amz-json-1.1', 'x-amzn-errortype': type });
          res.end(JSON.stringify({ __type: type, message }));
        };
        const ok = (payload: Record<string, unknown>) => {
          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
          res.end(JSON.stringify(payload));
        };

        if (op === 'SignUp') {
          if (JSON.parse(body || '{}').UserAttributes?.some((a: { Value?: string }) => a.Value === 'exists@acme.test')) {
            return fail(400, 'UsernameExistsException', 'User already exists');
          }
          if (omitCodeDeliveryOnSignUp) {
            return ok({ UserConfirmed: false, UserSub: 'sub-no-delivery' });
          }
          return ok({
            UserConfirmed: false,
            UserSub: 'sub-with-delivery',
            CodeDeliveryDetails: { Destination: 'n***@acme.test', DeliveryMedium: 'EMAIL' },
          });
        }

        if (op === 'ResendConfirmationCode') {
          if (resendBehavior === 'limit') return fail(400, 'LimitExceededException', 'Attempt limit exceeded');
          if (resendBehavior === 'delivery_fail') return fail(400, 'CodeDeliveryFailureException', 'SES delivery error');
          return ok({ CodeDeliveryDetails: { Destination: 'r***@acme.test', DeliveryMedium: 'EMAIL' } });
        }

        if (op === 'InitiateAuth') {
          return fail(400, 'UserNotConfirmedException', 'User is not confirmed.');
        }

        return fail(400, 'InvalidAction', `Unhandled ${op}`);
      });
    });

    await new Promise<void>((r) => mockCognito.listen(0, '127.0.0.1', r));
    const port = (mockCognito.address() as AddressInfo).port;
    const app = await createTestApp(
      createAuthConfig({
        issuerUrl: issuer.issuer,
        cognitoApiEndpoint: `http://127.0.0.1:${port}/`,
        clientId: 'client-1',
        clientSecret: 'secret-1',
        cognitoUsernameMode: 'alias',
      }),
    );

    try {
      // 1. SignUp omitting CodeDeliveryDetails must immediately fire ResendConfirmationCode.
      const s1 = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/signup',
        headers: { origin: 'http://localhost:3000' },
        payload: { email: 'nodelivery@acme.test', password: 'Correct-Horse-9' },
      });
      expect(s1.statusCode).toBe(200);
      expect(s1.json()).toEqual({ status: 'confirmation_required', delivery: 'r***@acme.test' });
      expect(ops).toEqual(['SignUp', 'ResendConfirmationCode']);

      // 2. Manual /resend surfaces CodeDeliveryFailureException (502) instead of returning false 200 code_sent.
      resendBehavior = 'delivery_fail';
      const rFail = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/resend',
        headers: { origin: 'http://localhost:3000' },
        payload: { email: 'nodelivery@acme.test' },
      });
      expect(rFail.statusCode).toBe(502);
      expect(rFail.json().code).toBe('code_delivery_failed');

      // 3. Unconfirmed login when Cognito rate-limits ResendConfirmationCode returns 403 confirmation_required
      //    with an honest rate-limit message rather than falsely claiming a new code was sent.
      resendBehavior = 'limit';
      const lLimited = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/login',
        headers: { origin: 'http://localhost:3000' },
        payload: { email: 'nodelivery@acme.test', password: 'Correct-Horse-9' },
      });
      expect(lLimited.statusCode).toBe(403);
      expect(lLimited.json().code).toBe('confirmation_required');
      expect(lLimited.json().message).toMatch(/rate-limited/i);

      // 4. Retrying SignUp when account exists and delivery hits rate limit surfaces 429 cleanly.
      const sLimit = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/signup',
        headers: { origin: 'http://localhost:3000' },
        payload: { email: 'exists@acme.test', password: 'Correct-Horse-9' },
      });
      expect(sLimit.statusCode).toBe(429);
      expect(sLimit.json().code).toBe('rate_limited');
    } finally {
      await app.close();
      await new Promise<void>((r) => mockCognito.close(() => r()));
    }
  });
});
