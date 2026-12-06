import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpException, SetMetadata } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AUTH_POLICY_KEY, WORKSPACE_CAPABILITY_KEY } from '../../common/constants/injection-tokens.js';
import { AccessPolicyGuard } from '../../common/guards/access-policy.guard.js';
import { formatFixedDecimal, toDecimal } from '../../common/utils/money.util.js';
import { envSchema } from '../../config/env.schema.js';
import { OidcService } from '../../modules/identity/services/oidc.service.js';
import { capabilitiesFor } from '../../modules/workspaces/capabilities.js';
import {
  AiService,
  buildDeterministicFixtureEmbedding,
} from '../ai/ai.service.js';

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

describe('Configuration, AI Embeddings, Decimal, and Security Guards Smoke Suite', () => {
  it('rejects dev credentials, mock providers, and placeholder secrets in production env validation', () => {
    const prodBad = envSchema.safeParse({
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgresql://proxipilot_app:local_app_password@localhost:5432/proxipilot',
      REDIS_URL: 'redis://:local_redis_password@localhost:6379/0',
      S3_BUCKET: 'proxipilot-prod-private',
      AI_PROVIDER: 'mock',
      OCR_PROVIDER: 'mock',
      SESSION_SECRET: 'GENERATE_A_RANDOM_LOCAL_VALUE_ON_FIRST_SETUP',
      COOKIE_SECRET: 'short',
    });

    expect(prodBad.success).toBe(false);
  });

  it('produces deterministic 1536-dim embeddings and validates Zod tool outputs', async () => {
    const config = new ConfigService({
      ai: { provider: 'mock', embeddingDimensions: 1536 },
    });
    const aiService = new AiService(config);
    aiService.onModuleInit();

    const queryEmbed = await aiService.embedText('high torque rotary actuator');
    const matchingEmbed = buildDeterministicFixtureEmbedding(
      'high torque rotary actuator flange',
      1536,
    );
    const unrelatedEmbed = buildDeterministicFixtureEmbedding(
      'timber office desk invoice',
      1536,
    );

    expect(queryEmbed.dimensions).toBe(1536);
    expect(queryEmbed.vector).toHaveLength(1536);
    expect(cosineSimilarity(queryEmbed.vector, matchingEmbed)).toBeGreaterThan(
      cosineSimilarity(queryEmbed.vector, unrelatedEmbed),
    );

    const schema = z.object({ summary: z.string(), ok: z.boolean() });
    const structured = await aiService.generateStructured({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      outputSchema: schema,
      schemaName: 'diagnostic_tool',
    });
    expect(structured.output).toEqual({
      summary: 'mock:diagnostic_tool',
      ok: true,
    });
  });

  it('preserves exact decimal arithmetic with decimal.js without IEEE-754 drift', () => {
    const subtotal = toDecimal('0.1').plus('0.2');
    expect(formatFixedDecimal(subtotal, 2)).toBe('0.30');
    expect(formatFixedDecimal(toDecimal('1200').times('20').times('1.18'), 2)).toBe(
      '28320.00',
    );
  });

  it('runs the access pipeline: unclassified deny, 401, CSRF, membership 404, capability 403', async () => {
    const config = new ConfigService({
      app: { appOrigin: 'http://localhost:3000', apiPublicOrigin: 'http://localhost:4000' },
    });
    const auth = {
      sessionId: 's1',
      userId: '22222222-2222-4222-8222-222222222222',
      issuer: 'https://issuer.test',
      email: 'ops@example.com',
      emailVerified: true,
      displayName: 'Ops',
      remember: false,
      idleExpiresAt: new Date(Date.now() + 60_000),
      absoluteExpiresAt: new Date(Date.now() + 120_000),
    };
    const good = 'good'.padEnd(43, 'x');
    const sessions = {
      readToken: (req: { cookies?: Record<string, string> }) => req.cookies?.sid ?? null,
      hasSessionCookie: (req: { cookies?: Record<string, string> }) => Boolean(req.cookies?.sid),
      resolve: async (token: string) => (token === good ? auth : null),
      verifyCsrf: (_id: string, token: unknown) => token === 'csrf-ok',
      clearCookie: () => undefined,
    };
    let role: 'owner' | 'admin' | 'member' | null = 'member';
    const workspaceAccess = {
      resolve: async (_userId: string, selector: { id?: string }) =>
        role
          ? {
              workspaceId: selector.id ?? '11111111-1111-4111-8111-111111111111',
              slug: 'acme',
              name: 'Acme',
              role,
              capabilities: capabilitiesFor(role),
            }
          : null,
    };
    const guard = new AccessPolicyGuard(
      new Reflector(),
      sessions as never,
      workspaceAccess as never,
      config,
    );

    const ctx = (handler: () => void, req: Record<string, unknown>) =>
      ({
        getType: () => 'http',
        getHandler: () => handler,
        getClass: () => class Dummy {},
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
      }) as never;
    const status = async (promise: Promise<unknown>) => {
      try {
        await promise;
        return 200;
      } catch (error) {
        return error instanceof HttpException ? error.getStatus() : 500;
      }
    };

    const unclassified = () => undefined;
    const authOnly = () => undefined;
    SetMetadata(AUTH_POLICY_KEY, 'authenticated')(authOnly);
    const manage = () => undefined;
    SetMetadata(AUTH_POLICY_KEY, 'workspace')(manage);
    SetMetadata(WORKSPACE_CAPABILITY_KEY, 'members.manage')(manage);

    const ws = '11111111-1111-4111-8111-111111111111';
    const base = { method: 'GET', headers: {}, cookies: { sid: good }, params: { workspaceId: ws } };

    expect(await status(guard.canActivate(ctx(unclassified, { ...base })))).toBe(403);
    expect(await status(guard.canActivate(ctx(authOnly, { ...base, cookies: {} })))).toBe(401);
    expect(await status(guard.canActivate(ctx(authOnly, { ...base })))).toBe(200);
    // member lacks members.manage
    expect(await status(guard.canActivate(ctx(manage, { ...base })))).toBe(403);
    role = 'admin';
    expect(await status(guard.canActivate(ctx(manage, { ...base })))).toBe(200);
    // conflicting X-Workspace-Id selector
    expect(
      await status(
        guard.canActivate(
          ctx(manage, {
            ...base,
            headers: { 'x-workspace-id': '33333333-3333-4333-8333-333333333333' },
          }),
        ),
      ),
    ).toBe(400);
    // removed membership: 404, no existence leak
    role = null;
    expect(await status(guard.canActivate(ctx(manage, { ...base })))).toBe(404);
    // cookie-authenticated mutation without CSRF token, and from a foreign origin
    expect(await status(guard.canActivate(ctx(authOnly, { ...base, method: 'POST' })))).toBe(403);
    expect(
      await status(
        guard.canActivate(
          ctx(authOnly, {
            ...base,
            method: 'POST',
            headers: { 'x-csrf-token': 'csrf-ok', origin: 'https://evil.test' },
          }),
        ),
      ),
    ).toBe(403);
    expect(
      await status(
        guard.canActivate(
          ctx(authOnly, {
            ...base,
            method: 'POST',
            headers: { 'x-csrf-token': 'csrf-ok', origin: 'http://localhost:3000' },
          }),
        ),
      ),
    ).toBe(200);
  });

  it('discovers a Cognito-style OIDC test issuer and builds PKCE S256 authorization URL', async () => {
    let baseUrl = '';
    const server = createServer((req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer: baseUrl,
            authorization_endpoint: `${baseUrl}/oauth2/authorize`,
            token_endpoint: `${baseUrl}/oauth2/token`,
            jwks_uri: `${baseUrl}/.well-known/jwks.json`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    try {
      const config = new ConfigService({
        app: { nodeEnv: 'test' },
        auth: {
          oidcEnabled: true,
          oidcIssuerUrl: baseUrl,
          oidcClientId: 'test-cognito-client',
          oidcClientSecret: 'test-cognito-secret',
          oidcRedirectUri: 'http://localhost:3000/api/v1/auth/callback',
          oidcScopes: 'openid email profile',
          oidcGoogleIdentityProvider: 'Google',
        },
      });
      const oidc = new OidcService(config);
      const started = await oidc.buildAuthorizationRequest({
        intent: 'login',
        provider: 'google',
        loginHint: 'ops@example.com',
      });
      const parsed = new URL(started.url);

      expect(parsed.origin).toBe(baseUrl);
      expect(parsed.pathname).toBe('/oauth2/authorize');
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.get('code_challenge')).toBeTruthy();
      expect(parsed.searchParams.get('state')).toBe(started.state);
      expect(parsed.searchParams.get('nonce')).toBe(started.nonce);
      expect(parsed.searchParams.get('identity_provider')).toBe('Google');
      expect(parsed.searchParams.get('login_hint')).toBe('ops@example.com');
      expect(parsed.searchParams.get('redirect_uri')).toBe(
        'http://localhost:3000/api/v1/auth/callback',
      );
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
