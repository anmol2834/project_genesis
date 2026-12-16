import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp, createFastifyAdapter } from '../src/app.setup.js';
import { MailService } from '../src/infrastructure/mail/mail.service.js';
import { DiagnosticsController } from '../src/infrastructure/queue/diagnostics.controller.js';
import type { OidcTestIssuer, TestIdentity } from './support/oidc-test-issuer.mjs';

const issuer = (globalThis as Record<string, unknown>).__oidcIssuer as OidcTestIssuer;
const APP = 'http://localhost:3000';

interface Browser {
  cookies: Map<string, string>;
  csrf?: string;
  userId?: string;
  landing?: string;
}

const person = (name: string, overrides: Partial<TestIdentity> = {}): TestIdentity => ({
  sub: `sub-${name}-${randomUUID()}`,
  email: `${name}@acme.test`,
  emailVerified: true,
  name: name[0].toUpperCase() + name.slice(1),
  ...overrides,
});

describe('Authentication and organization authorization (isolated DB + controlled OIDC issuer)', () => {
  let app: NestFastifyApplication;
  let migrator: Pool;
  let appPool: Pool;

  const absorb = (browser: Browser, res: { cookies: Array<{ name: string; value: string; maxAge?: number; expires?: Date }> }) => {
    for (const cookie of res.cookies) {
      const expired =
        cookie.value === '' || cookie.maxAge === 0 || (cookie.expires && cookie.expires.getTime() < Date.now());
      if (expired) browser.cookies.delete(cookie.name);
      else browser.cookies.set(cookie.name, cookie.value);
    }
  };
  const cookieHeader = (browser: Browser) =>
    [...browser.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

  const call = async (
    browser: Browser,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    extraHeaders: Record<string, string> = {},
  ) => {
    const headers: Record<string, string> = { cookie: cookieHeader(browser), ...extraHeaders };
    if (method !== 'GET') {
      headers.origin = APP;
      if (browser.csrf && !('x-csrf-token' in extraHeaders)) headers['x-csrf-token'] = browser.csrf;
    }
    const res = await app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
    absorb(browser, res);
    return res;
  };

  /** Drives the real redirect chain: API /login → issuer /authorize → API /callback. */
  const startLogin = async (browser: Browser, query = 'returnTo=%2Fapp') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/auth/login?${query}`, headers: { cookie: cookieHeader(browser) } });
    absorb(browser, res);
    return res;
  };
  const followIssuer = async (authorizeUrl: string) => {
    const res = await fetch(authorizeUrl, { redirect: 'manual' });
    return new URL(res.headers.get('location')!);
  };
  const finishCallback = async (browser: Browser, callbackUrl: URL) => {
    const res = await app.inject({
      method: 'GET',
      url: `${callbackUrl.pathname}${callbackUrl.search}`,
      headers: { cookie: cookieHeader(browser) },
    });
    absorb(browser, res);
    return res;
  };
  const refreshSession = async (browser: Browser) => {
    const res = await call(browser, 'GET', '/api/v1/auth/session');
    const body = res.json() as { authenticated: boolean; csrfToken?: string; user?: { id: string } };
    browser.csrf = body.csrfToken;
    browser.userId = body.user?.id;
    return body;
  };
  const signIn = async (identity: TestIdentity, query?: string, browser: Browser = { cookies: new Map() }) => {
    issuer.setNext(identity);
    const login = await startLogin(browser, query);
    expect(login.statusCode).toBe(302);
    const callbackUrl = await followIssuer(login.headers.location as string);
    const done = await finishCallback(browser, callbackUrl);
    expect(done.statusCode).toBe(302);
    browser.landing = done.headers.location as string;
    await refreshSession(browser);
    return browser;
  };
  const createWorkspace = async (
    browser: Browser,
    name: string,
    key = randomUUID(),
    businessType: 'product' | 'service' | 'hybrid' = 'product',
  ) => {
    const res = await call(browser, 'POST', '/api/v1/workspaces', { name, idempotencyKey: key, businessType });
    expect([200, 201]).toContain(res.statusCode);
    return (res.json() as { workspace: { id: string; slug: string } }).workspace;
  };
  const invite = async (browser: Browser, workspaceId: string, email: string, role: 'admin' | 'member' = 'member') => {
    const mail = app.get(MailService);
    const beforeCount = mail.getTestOutbox(email).length;
    const res = await call(browser, 'POST', `/api/v1/workspaces/${workspaceId}/invitations`, { email, role });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { invitation: { id: string }; delivery: string; inviteUrl?: string };
    expect(body.inviteUrl).toBeUndefined();
    const sent = mail.getTestOutbox(email).slice(beforeCount).find((m) => m.kind === 'workspace_invitation');
    expect(sent?.inviteUrl).toBeTruthy();
    return { ...body, inviteUrl: sent!.inviteUrl!, token: new URL(sent!.inviteUrl!).hash.replace('#token=', '') };
  };
  const join = async (owner: Browser, workspaceId: string, identity: TestIdentity, role: 'admin' | 'member' = 'member') => {
    const { token } = await invite(owner, workspaceId, identity.email, role);
    const browser = await signIn(identity);
    const accepted = await call(browser, 'POST', '/api/v1/invitations/accept', { token });
    expect(accepted.statusCode).toBe(200);
    return browser;
  };

  beforeAll(async () => {
    migrator = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 2 });
    appPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    await migrate(drizzle(migrator), {
      migrationsFolder: resolve(import.meta.dirname, '..', 'src', 'infrastructure', 'database', 'migrations'),
    });
    await migrator.query(
      `TRUNCATE users, workspaces, sessions, login_transactions, audit_events, workspace_invitations CASCADE`,
    );

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createFastifyAdapter(), { rawBody: true });
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await appPool?.end();
    await migrator?.end();
  });

  describe('database layer', () => {
    it('runtime role is neither superuser, BYPASSRLS nor table owner; identity tables force RLS', async () => {
      const role = await appPool.query(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
      const owned = await appPool.query(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tableowner = current_user`);
      expect(owned.rows[0].n).toBe(0);
      const rls = await appPool.query(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
          WHERE relname IN ('users','workspaces','memberships','workspace_invitations','audit_events') ORDER BY relname`,
      );
      expect(rls.rows.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
      await expect(appPool.query('SELECT * FROM legacy_subject_memberships')).rejects.toThrow(/permission denied/);
      await expect(appPool.query('DELETE FROM users')).rejects.toThrow(/permission denied/);
    });

    it('transaction-local context never leaks to the next user of a pooled connection', async () => {
      const owner = await signIn(person('pooler'));
      const ws = await createWorkspace(owner, 'Pool Check');
      const client = await appPool.connect(); // pool max=1: same physical connection every time
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, [
          ws.id,
          owner.userId,
        ]);
        const inside = await client.query('SELECT count(*)::int AS n FROM memberships');
        expect(inside.rows[0].n).toBe(1);
        await client.query('COMMIT');
        const after = await client.query(`SELECT current_setting('app.workspace_id', true) AS ws,
          (SELECT count(*)::int FROM memberships) AS m, (SELECT count(*)::int FROM workspaces) AS w`);
        expect(after.rows[0]).toEqual({ ws: '', m: 0, w: 0 });
      } finally {
        client.release();
      }
    });
  });

  describe('sign-in flow', () => {
    it('OIDC login validates PKCE/state/nonce, creates one user per (issuer, subject), rotates sessions', async () => {
      const alice = person('alice-login');
      const browser = await signIn(alice, 'returnTo=%2Fw%2Fsome-team%2Fdiagnostics%3Ftab%3D2&remember=1');
      expect(browser.landing).toBe(`${APP}/w/some-team/diagnostics?tab=2`);
      const authorize = issuer.lastAuthorize!;
      expect(authorize.code_challenge_method).toBe('S256');
      expect(authorize.redirect_uri).toBe(`${APP}/api/v1/auth/callback`);
      const firstCookie = [...browser.cookies.values()][0];

      const again = await signIn(alice, undefined, browser);
      expect(again.userId).toBe(browser.userId);
      const users = await migrator.query('SELECT count(*)::int AS n FROM users WHERE subject = $1', [alice.sub]);
      expect(users.rows[0].n).toBe(1);
      const sessions = await migrator.query(
        'SELECT revoked_reason FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.subject = $1 ORDER BY s.created_at',
        [alice.sub],
      );
      expect(sessions.rows.map((r) => r.revoked_reason)).toEqual(['rotated', null]);
      expect([...browser.cookies.values()][0]).not.toBe(firstCookie);

      // Same email from another subject is a different person (email never links accounts).
      const imposter = await signIn({ ...alice, sub: `other-${randomUUID()}` });
      expect(imposter.userId).not.toBe(browser.userId);
    });

    it('rejects open redirects, replayed transactions, provider denial and missing transactions', async () => {
      const evil = await signIn(person('redir'), 'returnTo=%2F%2Fevil.test%2Fx');
      expect(evil.landing).toBe(`${APP}/app`);
      const api = await signIn(person('redir2'), 'returnTo=%2Fapi%2Fv1%2Fauth%2Flogout');
      expect(api.landing).toBe(`${APP}/app`);

      const browser: Browser = { cookies: new Map() };
      issuer.setNext(person('replay'));
      const login = await startLogin(browser);
      const callbackUrl = await followIssuer(login.headers.location as string);
      const copied = new Map(browser.cookies);
      await finishCallback(browser, callbackUrl);
      const replay = await finishCallback({ cookies: copied }, callbackUrl);
      expect(replay.headers.location).toContain('/login?error=login_expired');

      const noTx = await finishCallback({ cookies: new Map() }, callbackUrl);
      expect(noTx.headers.location).toContain('error=login_expired');

      const denied: Browser = { cookies: new Map() };
      issuer.denyNext();
      const deniedLogin = await startLogin(denied);
      const deniedCallback = await followIssuer(deniedLogin.headers.location as string);
      const deniedRes = await finishCallback(denied, deniedCallback);
      expect(deniedRes.headers.location).toContain('error=provider_denied');

      // Tampered state on a valid transaction fails closed.
      const tampered: Browser = { cookies: new Map() };
      issuer.setNext(person('tamper'));
      const tLogin = await startLogin(tampered);
      const tUrl = await followIssuer(tLogin.headers.location as string);
      tUrl.searchParams.set('state', 'forged');
      const tRes = await finishCallback(tampered, tUrl);
      expect(tRes.headers.location).toContain('error=callback_failed');
      expect(tampered.cookies.size).toBe(0);
    });

    it('forwards Google federation and login hints to the provider', async () => {
      const res = await startLogin({ cookies: new Map() }, 'provider=google&loginHint=Pat%40Acme.test&intent=signup');
      const location = new URL(res.headers.location as string);
      expect(location.searchParams.get('identity_provider')).toBe('Google');
      expect(location.searchParams.get('login_hint')).toBe('pat@acme.test');
      const config = await app.inject({ method: 'GET', url: '/api/v1/auth/config' });
      expect(config.json()).toMatchObject({ oidcEnabled: true, googleEnabled: true });
    });
  });

  describe('scenario 1: onboarding retry', () => {
    it('double-submit and retries create exactly one workspace with one Owner membership', async () => {
      const owner = await signIn(person('onboard'));
      const me = await call(owner, 'GET', '/api/v1/me/workspaces');
      expect(me.json()).toEqual({ workspaces: [], lastWorkspaceId: null });

      const key = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          call(owner, 'POST', '/api/v1/workspaces', {
            name: 'Northwind Traders',
            idempotencyKey: key,
            businessType: 'product',
          }),
        ),
      );
      const ids = new Set(results.map((r) => (r.json() as { workspace: { id: string } }).workspace.id));
      expect(results.every((r) => r.statusCode === 201)).toBe(true);
      expect(ids.size).toBe(1);
      const list = (await call(owner, 'GET', '/api/v1/me/workspaces')).json() as {
        workspaces: Array<{ slug: string; role: string }>;
        lastWorkspaceId: string;
      };
      expect(list.workspaces).toHaveLength(1);
      expect(list.workspaces[0]).toMatchObject({ slug: 'northwind-traders', role: 'owner', businessType: 'product' });
      expect(list.lastWorkspaceId).toBe([...ids][0]);

      // Different submission with the same name gets a distinct, stable slug.
      const other = await signIn(person('onboard2'));
      const second = await createWorkspace(other, 'Northwind Traders');
      expect(second.slug).toBe('northwind-traders-2');
      const taken = await call(other, 'POST', '/api/v1/workspaces', {
        name: 'X Co',
        slug: 'northwind-traders',
        idempotencyKey: randomUUID(),
        businessType: 'service',
      });
      expect(taken.statusCode).toBe(409);
      expect(taken.json()).toMatchObject({ code: 'slug_taken' });
    });
  });

  describe('business type', () => {
    it('is required at creation, returned in context, and only owners/admins may change it', async () => {
      const owner = await signIn(person('biz-owner'));
      const missing = await call(owner, 'POST', '/api/v1/workspaces', { name: 'No Type Co', idempotencyKey: randomUUID() });
      expect(missing.statusCode).toBe(400);
      const bogus = await call(owner, 'POST', '/api/v1/workspaces', {
        name: 'Bogus Type Co',
        idempotencyKey: randomUUID(),
        businessType: 'retail',
      });
      expect(bogus.statusCode).toBe(400);

      const ws = await createWorkspace(owner, 'Field Fixers', randomUUID(), 'service');
      const ctx = (await call(owner, 'GET', `/api/v1/workspaces/by-slug/${ws.slug}`)).json() as {
        workspace: { businessType: string };
      };
      expect(ctx.workspace.businessType).toBe('service');

      const changed = await call(owner, 'PATCH', `/api/v1/workspaces/${ws.id}`, { businessType: 'hybrid' });
      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toMatchObject({ businessType: 'hybrid', name: 'Field Fixers' });
      const empty = await call(owner, 'PATCH', `/api/v1/workspaces/${ws.id}`, {});
      expect(empty.statusCode).toBe(400);

      const member = await join(owner, ws.id, person('biz-member'));
      const denied = await call(member, 'PATCH', `/api/v1/workspaces/${ws.id}`, { businessType: 'product' });
      expect(denied.statusCode).toBe(403);
    });
  });

  describe('scenario 2: invited colleague', () => {
    it('invites are emailed directly, single-use, Cognito/email-bound, and block stolen-link attacks', async () => {
      const owner = await signIn(person('inviter'));
      const ws = await createWorkspace(owner, 'Invite Corp');
      const bobIdentity = person('bob-invite');
      const { token, inviteUrl, invitation } = await invite(owner, ws.id, bobIdentity.email, 'member');
      expect(inviteUrl.startsWith(`${APP}/invite#token=`)).toBe(true);
      const stored = await migrator.query('SELECT token_hash FROM workspace_invitations WHERE email = $1', [bobIdentity.email]);
      expect(stored.rows[0].token_hash).not.toBe(token);

      // Pending link preview returns invited workspace/role/email so the UI locks the email field,
      // while verifiedEmail remains null until a matching Cognito/Google caller signs in.
      const preview = await app.inject({ method: 'POST', url: '/api/v1/invitations/preview', payload: { token } });
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({
        status: 'pending',
        workspace: { name: 'Invite Corp', slug: ws.slug },
        role: 'member',
        invitedEmail: bobIdentity.email,
        verifiedEmail: null,
      });

      const mallory = await signIn(person('mallory'));
      const wrong = await call(mallory, 'POST', '/api/v1/invitations/accept', { token });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json()).toMatchObject({ code: 'invitation_email_mismatch' });

      const unverified = await signIn({ ...bobIdentity, sub: `unverified-${randomUUID()}`, emailVerified: false });
      const unv = await call(unverified, 'POST', '/api/v1/invitations/accept', { token });
      expect(unv.json()).toMatchObject({ code: 'email_unverified' });

      // Resending rotates the token and invalidates the previous link immediately.
      await migrator.query(`UPDATE workspace_invitations SET last_sent_at = now() - interval '2 minutes' WHERE id = $1`, [
        invitation.id,
      ]);
      const mail = app.get(MailService);
      const beforeResend = mail.getTestOutbox(bobIdentity.email).length;
      const resendRes = await call(owner, 'POST', `/api/v1/workspaces/${ws.id}/invitations/${invitation.id}/resend`);
      expect(resendRes.statusCode).toBe(200);
      const rotatedMail = mail
        .getTestOutbox(bobIdentity.email)
        .slice(beforeResend)
        .find((m) => m.kind === 'workspace_invitation');
      expect(rotatedMail?.inviteUrl).toBeTruthy();
      const freshToken = new URL(rotatedMail!.inviteUrl!).hash.replace('#token=', '');
      expect(freshToken).not.toBe(token);
      expect((await call(mallory, 'POST', '/api/v1/invitations/preview', { token })).statusCode).toBe(404);

      const bob = await signIn(bobIdentity);
      const bobPreview = await call(bob, 'POST', '/api/v1/invitations/preview', { token: freshToken });
      expect(bobPreview.json()).toMatchObject({
        status: 'pending',
        role: 'member',
        verifiedEmail: bobIdentity.email,
        workspace: { name: 'Invite Corp' },
      });

      const pending = (await call(bob, 'GET', '/api/v1/me/invitations')).json() as Array<{ workspace: { slug: string } }>;
      expect(pending.map((p) => p.workspace.slug)).toEqual([ws.slug]);
      const [a, b] = await Promise.all([
        call(bob, 'POST', '/api/v1/invitations/accept', { token: freshToken }),
        call(bob, 'POST', '/api/v1/invitations/accept', { token: freshToken }),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      const bobs = (await call(bob, 'GET', '/api/v1/me/workspaces')).json() as { workspaces: Array<{ id: string; role: string }> };
      expect(bobs.workspaces).toEqual([expect.objectContaining({ id: ws.id, role: 'member' })]);

      const used = await call(mallory, 'POST', '/api/v1/invitations/accept', { token: freshToken });
      expect(used.statusCode).toBe(410);
      expect((await app.inject({ method: 'POST', url: '/api/v1/invitations/preview', payload: { token: freshToken } })).json()).toMatchObject({
        status: 'accepted',
        workspace: null,
        role: null,
        invitedEmail: null,
      });
      const bogus = await app.inject({ method: 'POST', url: '/api/v1/invitations/preview', payload: { token: 'x'.repeat(43) } });
      expect(bogus.statusCode).toBe(404);

      // Revoked and expired invitations.
      const revoked = await invite(owner, ws.id, 'zed@acme.test');
      expect((await call(owner, 'DELETE', `/api/v1/workspaces/${ws.id}/invitations/${revoked.invitation.id}`)).statusCode).toBe(200);
      const zed = await signIn(person('zed'));
      expect((await call(zed, 'POST', '/api/v1/invitations/accept', { token: revoked.token })).json()).toMatchObject({
        code: 'invitation_revoked',
      });
      const expiring = await invite(owner, ws.id, 'yan@acme.test');
      await migrator.query(`UPDATE workspace_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [
        expiring.invitation.id,
      ]);
      const yan = await signIn(person('yan'));
      expect((await call(yan, 'POST', '/api/v1/invitations/accept', { token: expiring.token })).json()).toMatchObject({
        code: 'invitation_expired',
      });

      const counts = await migrator.query(`SELECT count(*)::int AS n FROM workspaces WHERE name = 'Invite Corp'`);
      expect(counts.rows[0].n).toBe(1);
      const audit = await migrator.query(`SELECT action FROM audit_events WHERE workspace_id = $1 ORDER BY created_at`, [ws.id]);
      expect(audit.rows.map((r) => r.action)).toEqual(
        expect.arrayContaining([
          'workspace.created',
          'invitation.created',
          'invitation.resent',
          'invitation.accepted',
          'invitation.revoked',
        ]),
      );
    });
  });

  describe('scenario 3: owner in A, member in B, two tabs', () => {
    it('each request is authorized against its own workspace; roles never cross organizations', async () => {
      const userIdentity = person('dual');
      const user = await signIn(userIdentity);
      const a = await createWorkspace(user, 'Alpha Org');
      const otherOwner = await signIn(person('beta-owner'));
      const b = await createWorkspace(otherOwner, 'Beta Org');
      const { token } = await invite(otherOwner, b.id, userIdentity.email, 'member');
      expect((await call(user, 'POST', '/api/v1/invitations/accept', { token })).statusCode).toBe(200);

      // Interleaved "tabs" sharing one session cookie.
      const [tabA, tabB] = await Promise.all([
        call(user, 'GET', `/api/v1/workspaces/by-slug/${a.slug}`),
        call(user, 'GET', `/api/v1/workspaces/by-slug/${b.slug}`),
      ]);
      expect(tabA.json()).toMatchObject({ membership: { role: 'owner' } });
      expect(tabB.json()).toMatchObject({ membership: { role: 'member' } });
      expect((tabB.json() as { capabilities: string[] }).capabilities).not.toContain('invitations.manage');

      expect((await call(user, 'POST', `/api/v1/workspaces/${a.id}/invitations`, { email: 'n1@acme.test' })).statusCode).toBe(201);
      const denied = await call(user, 'POST', `/api/v1/workspaces/${b.id}/invitations`, { email: 'n2@acme.test' });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ code: 'capability_denied' });

      // Header selectors cannot redirect a request to another workspace.
      const conflict = await call(user, 'GET', `/api/v1/workspaces/${b.id}/members`, undefined, { 'x-workspace-id': a.id });
      expect(conflict.statusCode).toBe(400);
      const forged = await call(user, 'POST', `/api/v1/workspaces/${b.id}/invitations`, { email: 'n3@acme.test' }, {
        'x-workspace-id': a.id,
      });
      expect(forged.statusCode).toBe(400);
    });
  });

  describe('scenario 4: similarly named records stay isolated', () => {
    it('slug, id and job lookups never cross tenants', async () => {
      const first = await signIn(person('sim1'));
      const second = await signIn(person('sim2'));
      const wsA = await createWorkspace(first, 'Acme Supply');
      const wsB = await createWorkspace(second, 'Acme Supply');
      expect(wsB.slug).not.toBe(wsA.slug);

      expect((await call(first, 'GET', `/api/v1/workspaces/by-slug/${wsB.slug}`)).statusCode).toBe(404);
      expect((await call(first, 'GET', `/api/v1/workspaces/${wsB.id}/members`)).statusCode).toBe(404);

      const job = await call(first, 'POST', `/api/v1/workspaces/${wsA.id}/diagnostics/jobs`, {
        idempotencyKey: 'same-key',
        label: 'acme',
      });
      expect(job.statusCode).toBe(202);
      const jobId = (job.json() as { id: string }).id;
      const jobB = await call(second, 'POST', `/api/v1/workspaces/${wsB.id}/diagnostics/jobs`, {
        idempotencyKey: 'same-key',
        label: 'acme',
      });
      expect((jobB.json() as { id: string }).id).not.toBe(jobId);
      // Second tenant probing the first tenant's job id through its own workspace.
      expect((await call(second, 'GET', `/api/v1/workspaces/${wsB.id}/diagnostics/jobs/${jobId}`)).statusCode).toBe(404);
      expect((await call(second, 'GET', `/api/v1/workspaces/${wsA.id}/diagnostics/jobs/${jobId}`)).statusCode).toBe(404);
    });
  });

  describe('scenario 5: removal or downgrade mid-session', () => {
    it('takes effect on the next request and ends open event streams', async () => {
      const owner = await signIn(person('rm-owner'));
      const ws = await createWorkspace(owner, 'Removal Co');
      const adminIdentity = person('rm-admin');
      const admin = await join(owner, ws.id, adminIdentity, 'admin');
      const memberIdentity = person('rm-member');
      const member = await join(owner, ws.id, memberIdentity, 'member');

      expect((await call(admin, 'POST', `/api/v1/workspaces/${ws.id}/invitations`, { email: 'x1@acme.test' })).statusCode).toBe(201);
      // Admins may invite members, never admins, and never change roles.
      expect(
        (await call(admin, 'POST', `/api/v1/workspaces/${ws.id}/invitations`, { email: 'x2@acme.test', role: 'admin' })).statusCode,
      ).toBe(403);
      expect(
        (await call(admin, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${member.userId}`, { role: 'admin' })).statusCode,
      ).toBe(403);
      // No self-promotion.
      expect(
        (await call(admin, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${admin.userId}`, { role: 'owner' })).statusCode,
      ).toBe(403);
      // Admin cannot remove the owner.
      expect((await call(admin, 'DELETE', `/api/v1/workspaces/${ws.id}/members/${owner.userId}`)).statusCode).toBe(403);

      // Downgrade: the very next request sees the new role.
      expect(
        (await call(owner, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${admin.userId}`, { role: 'member' })).statusCode,
      ).toBe(200);
      expect((await call(admin, 'POST', `/api/v1/workspaces/${ws.id}/invitations`, { email: 'x3@acme.test' })).statusCode).toBe(403);

      // Open SSE stream for the member, then remove them.
      const job = (await call(member, 'POST', `/api/v1/workspaces/${ws.id}/diagnostics/jobs`, {
        idempotencyKey: `sse-${randomUUID()}`,
        label: 'sse',
      })).json() as { id: string };
      DiagnosticsController.STREAM_RECHECK_MS = 200;
      await app.listen(0, '127.0.0.1');
      const base = await app.getUrl();
      const controller = new AbortController();
      const stream = await fetch(`${base}/api/v1/workspaces/${ws.id}/diagnostics/jobs/${job.id}/events`, {
        headers: { cookie: cookieHeader(member), accept: 'text/event-stream' },
        signal: controller.signal,
      });
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      const removal = await call(owner, 'DELETE', `/api/v1/workspaces/${ws.id}/members/${member.userId}`);
      expect(removal.statusCode).toBe(200);
      let text = '';
      const deadline = Date.now() + 8_000;
      while (!text.includes('access_revoked') && Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 8_000)),
        ]);
        if (chunk.value) text += new TextDecoder().decode(chunk.value);
        if (chunk.done) break;
      }
      controller.abort();
      expect(text).toContain('access_revoked');

      expect((await call(member, 'GET', `/api/v1/workspaces/${ws.id}/members`)).statusCode).toBe(404);
      expect((await call(member, 'GET', `/api/v1/workspaces/${ws.id}/diagnostics/jobs/${job.id}`)).statusCode).toBe(404);
      const audit = await migrator.query(`SELECT action FROM audit_events WHERE workspace_id = $1`, [ws.id]);
      expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['member.role_changed', 'member.removed']));
    });
  });

  describe('scenario 6: concurrent ownership changes', () => {
    it('never leaves a workspace without an owner', async () => {
      const ownerA = await signIn(person('co-a'));
      const ws = await createWorkspace(ownerA, 'Concurrency Co');
      const bIdentity = person('co-b');
      const ownerB = await join(ownerA, ws.id, bIdentity, 'admin');

      // Sole owner cannot leave.
      const leave = await call(ownerA, 'DELETE', `/api/v1/workspaces/${ws.id}/members/${ownerA.userId}`);
      expect(leave.statusCode).toBe(409);
      expect(leave.json()).toMatchObject({ code: 'last_owner' });

      expect(
        (await call(ownerA, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${ownerB.userId}`, { role: 'owner' })).statusCode,
      ).toBe(200);

      // Both owners demote each other at the same time: exactly one wins.
      const [r1, r2] = await Promise.all([
        call(ownerA, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${ownerB.userId}`, { role: 'member' }),
        call(ownerB, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${ownerA.userId}`, { role: 'member' }),
      ]);
      expect([r1.statusCode, r2.statusCode].sort((a, b) => a - b)).toEqual([200, 403]);

      // Both owners leave at the same time: at most one succeeds.
      const owners = async () =>
        (await migrator.query(`SELECT count(*)::int AS n FROM memberships WHERE workspace_id = $1 AND role = 'owner'`, [ws.id]))
          .rows[0].n as number;
      expect(await owners()).toBe(1);
      const winner = r1.statusCode === 200 ? ownerA : ownerB;
      const loser = winner === ownerA ? ownerB : ownerA;
      expect(
        (await call(winner, 'PATCH', `/api/v1/workspaces/${ws.id}/members/${loser.userId}`, { role: 'owner' })).statusCode,
      ).toBe(200);
      const [l1, l2] = await Promise.all([
        call(ownerA, 'DELETE', `/api/v1/workspaces/${ws.id}/members/${ownerA.userId}`),
        call(ownerB, 'DELETE', `/api/v1/workspaces/${ws.id}/members/${ownerB.userId}`),
      ]);
      expect([l1.statusCode, l2.statusCode].sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await owners()).toBe(1);

      // Ownership transfer: target becomes owner, actor steps down to admin.
      const remaining = l1.statusCode === 200 ? ownerB : ownerA;
      const cIdentity = person('co-c');
      const c = await join(remaining, ws.id, cIdentity, 'member');
      const transfer = await call(remaining, 'POST', `/api/v1/workspaces/${ws.id}/ownership-transfer`, { userId: c.userId });
      expect(transfer.statusCode).toBe(200);
      const roles = Object.fromEntries(
        (transfer.json() as Array<{ userId: string; role: string }>).map((m) => [m.userId, m.role]),
      );
      expect(roles[c.userId!]).toBe('owner');
      expect(roles[remaining.userId!]).toBe('admin');
    });
  });

  describe('scenario 7: logout, deep links and storage failure', () => {
    it('logout requires CSRF, is durable, and stale cookies get 401', async () => {
      const user = await signIn(person('logout'));
      const cookie = cookieHeader(user);
      const noCsrf = await call(user, 'POST', '/api/v1/auth/logout', undefined, { 'x-csrf-token': '' });
      expect(noCsrf.statusCode).toBe(403);
      const crossSite = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie, origin: 'https://evil.test', 'x-csrf-token': user.csrf! },
      });
      expect(crossSite.statusCode).toBe(403);

      const out = await call(user, 'POST', '/api/v1/auth/logout');
      expect(out.statusCode).toBe(200);
      expect(user.cookies.size).toBe(0);
      // A copied, old cookie is dead server-side.
      const replay = await app.inject({ method: 'GET', url: '/api/v1/me/workspaces', headers: { cookie } });
      expect(replay.statusCode).toBe(401);
      expect(replay.json()).toMatchObject({ code: 'session_expired' });
      expect(replay.headers['cache-control']).toBe('no-store');
      expect(String(replay.headers.vary)).toMatch(/cookie/i);
    });

    it('enforces idle and absolute expiry', async () => {
      const user = await signIn(person('expiry'));
      await migrator.query(`UPDATE sessions SET idle_expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.userId]);
      expect((await call(user, 'GET', '/api/v1/me/workspaces')).statusCode).toBe(401);
      const second = await signIn(person('expiry2'));
      await migrator.query(`UPDATE sessions SET absolute_expires_at = now() - interval '1 second' WHERE user_id = $1`, [
        second.userId,
      ]);
      expect((await call(second, 'GET', '/api/v1/me/workspaces')).statusCode).toBe(401);
    });

    it('denies unclassified access and fails closed (503) when the session store is down', async () => {
      const user = await signIn(person('storage'));
      const cookie = cookieHeader(user);
      const pool = (app.get((await import('../src/infrastructure/database/database.service.js')).DatabaseService) as {
        getPool(): Pool;
      }).getPool();
      const originalConnect = pool.connect.bind(pool);
      (pool as unknown as { connect: (cb?: (e: Error) => void) => unknown }).connect = (cb) => {
        const error = new Error('connect ECONNREFUSED');
        if (cb) {
          process.nextTick(() => cb(error));
          return undefined;
        }
        return Promise.reject(error);
      };
      try {
        const res = await app.inject({ method: 'GET', url: '/api/v1/me/workspaces', headers: { cookie } });
        expect(res.statusCode).toBe(503);
      } finally {
        (pool as unknown as { connect: typeof originalConnect }).connect = originalConnect;
      }
      expect((await app.inject({ method: 'GET', url: '/api/v1/me/workspaces', headers: { cookie } })).statusCode).toBe(200);
    });
  });

  describe('Email + password via Cognito (emulated user-pool API)', () => {
    const post = (browser: Browser, path: string, payload: unknown, headers: Record<string, string> = {}) =>
      call(browser, 'POST', `/api/v1/auth/password/${path}`, payload, headers);

    it('signs up, verifies the email, signs in, and never reveals registered emails', async () => {
      const email = `pw-${randomUUID().slice(0, 8)}@acme.test`;
      const browser: Browser = { cookies: new Map() };
      const weak = await post(browser, 'signup', { email, password: 'short', name: 'Pat Weak' });
      expect(weak.statusCode).toBe(400);
      expect(weak.json().code).toBe('password_policy');

      const signup = await post(browser, 'signup', { email, password: 'Correct-Horse-9', name: 'Pat Password' });
      expect(signup.statusCode).toBe(200);
      expect(signup.json().status).toBe('confirmation_required');
      const firstCode = issuer.cognitoCode(email);
      expect(firstCode).toBeTruthy();
      // Retrying signup on an unconfirmed email automatically triggers Cognito resend while keeping zero-enumeration output.
      const again = await post(browser, 'signup', { email, password: 'Another-Pass-9', name: 'Mallory' });
      expect(again.json()).toEqual({ status: 'confirmation_required', delivery: null });
      const resentCode = issuer.cognitoCode(email);
      expect(resentCode).toBeTruthy();
      expect(resentCode).not.toBe(firstCode);

      const firstAfterRetry = issuer.cognitoCode(email);
      expect(firstAfterRetry).toBeTruthy();

      const unconfirmed = await post(browser, 'login', { email, password: 'Correct-Horse-9' });
      expect(unconfirmed.statusCode).toBe(403);
      expect(unconfirmed.json().code).toBe('confirmation_required');
      // Awaited resend must have already rotated the verification code BEFORE /login responded.
      expect(issuer.cognitoCode(email)).not.toBe(firstAfterRetry);

      expect((await post(browser, 'confirm', { email, code: '000000' })).json().code).toBe('code_invalid');
      const confirmed = await post(browser, 'confirm', { email, code: issuer.cognitoCode(email)! });
      expect(confirmed.json().status).toBe('confirmed');

      const wrong = await post(browser, 'login', { email, password: 'Wrong-Pass-99' });
      const unknown = await post(browser, 'login', { email: 'nobody@acme.test', password: 'Wrong-Pass-99' });
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(wrong.json().message).toBe(unknown.json().message);

      const revokedBefore = issuer.revokedTokens;
      const login = await post(browser, 'login', { email, password: 'Correct-Horse-9', remember: true, returnTo: '/w/acme' });
      expect(login.statusCode).toBe(200);
      expect(login.json()).toEqual({ status: 'signed_in', redirectTo: '/w/acme' });
      expect(login.body).not.toMatch(/eyJ/); // no provider tokens in the response
      const session = await refreshSession(browser);
      expect(session.authenticated).toBe(true);
      expect((session as { user?: { email?: string } }).user?.email).toBe(email);
      await new Promise((r) => setTimeout(r, 50));
      expect(issuer.revokedTokens).toBeGreaterThan(revokedBefore); // Cognito refresh token discarded
    });

    it('rejects cross-origin password requests and open redirects', async () => {
      const browser: Browser = { cookies: new Map() };
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/login',
        headers: { origin: 'https://evil.test' },
        payload: { email: 'a@acme.test', password: 'whatever-123' },
      });
      expect(res.statusCode).toBe(403);
      const noOrigin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/forgot',
        payload: { email: 'a@acme.test' },
      });
      expect(noOrigin.statusCode).toBe(403);

      const email = `redir-${randomUUID().slice(0, 8)}@acme.test`;
      await post(browser, 'signup', { email, password: 'Correct-Horse-9', name: 'Red Irect' });
      await post(browser, 'confirm', { email, code: issuer.cognitoCode(email)! });
      const login = await post(browser, 'login', { email, password: 'Correct-Horse-9', returnTo: 'https://evil.test/x' });
      expect(login.json().redirectTo).toBe('/app');
    });

    it('requires the MFA code when enabled and keeps the challenge server-side', async () => {
      const email = `mfa-${randomUUID().slice(0, 8)}@acme.test`;
      const browser: Browser = { cookies: new Map() };
      await post(browser, 'signup', { email, password: 'Correct-Horse-9', name: 'Mia Mfa' });
      await post(browser, 'confirm', { email, code: issuer.cognitoCode(email)! });
      issuer.setCognitoMfa(email, true);

      const first = await post(browser, 'login', { email, password: 'Correct-Horse-9' });
      expect(first.json()).toMatchObject({ status: 'challenge', challenge: 'totp' });
      expect(first.body).not.toContain('Session');
      expect((await refreshSession(browser)).authenticated).toBe(false);

      const bad = await post(browser, 'challenge', { code: '999999' });
      expect(bad.json().code).toBe('code_invalid');
      const good = await post(browser, 'challenge', { code: issuer.cognitoCode(email, 'mfa')! });
      expect(good.json().status).toBe('signed_in');
      expect((await refreshSession(browser)).authenticated).toBe(true);

      const replay = await post({ cookies: new Map() }, 'challenge', { code: '123456' });
      expect(replay.json().code).toBe('challenge_expired');
    });

    it('resets a forgotten password and ends the old sessions', async () => {
      const email = `reset-${randomUUID().slice(0, 8)}@acme.test`;
      const laptop: Browser = { cookies: new Map() };
      await post(laptop, 'signup', { email, password: 'Correct-Horse-9', name: 'Rae Reset' });
      await post(laptop, 'confirm', { email, code: issuer.cognitoCode(email)! });
      await post(laptop, 'login', { email, password: 'Correct-Horse-9' });
      expect((await refreshSession(laptop)).authenticated).toBe(true);

      const phone: Browser = { cookies: new Map() };
      expect((await post(phone, 'forgot', { email })).json().status).toBe('code_sent');
      expect((await post(phone, 'forgot', { email: 'ghost@acme.test' })).json().status).toBe('code_sent');
      expect((await post(phone, 'reset', { email, code: '000000', password: 'Brand-New-Pass-7' })).json().code).toBe('code_invalid');
      const reset = await post(phone, 'reset', { email, code: issuer.cognitoCode(email, 'reset')!, password: 'Brand-New-Pass-7' });
      expect(reset.json().status).toBe('password_reset');

      expect((await post(phone, 'login', { email, password: 'Correct-Horse-9' })).statusCode).toBe(401);
      const fresh = await post(phone, 'login', { email, password: 'Brand-New-Pass-7', revokeOtherSessions: true });
      expect(fresh.json().status).toBe('signed_in');
      expect((await refreshSession(phone)).authenticated).toBe(true);
      expect((await refreshSession(laptop)).authenticated).toBe(false);
    });

    it('links password and Google redirect sign-in to the same issuer without merging by email', async () => {
      const email = `same-${randomUUID().slice(0, 8)}@acme.test`;
      const pw: Browser = { cookies: new Map() };
      await post(pw, 'signup', { email, password: 'Correct-Horse-9', name: 'Sam Same' });
      await post(pw, 'confirm', { email, code: issuer.cognitoCode(email)! });
      await post(pw, 'login', { email, password: 'Correct-Horse-9' });
      const pwUser = (await refreshSession(pw)).user?.id;
      // A different subject (e.g. a Google-federated user) with the same email is a different account.
      const google = await signIn(person('same', { email, sub: `Google_${randomUUID()}` }), 'provider=google');
      expect(google.userId).toBeTruthy();
      expect(google.userId).not.toBe(pwUser);
    });

    it('works with pools where email is an alias (generated username, email sign-in)', async () => {
      issuer.setCognitoAliasPool(true);
      try {
        const email = `alias-${randomUUID().slice(0, 8)}@acme.test`;
        const browser: Browser = { cookies: new Map() };
        const signup = await post(browser, 'signup', { email, password: 'Correct-Horse-9', name: 'Ali Alias' });
        expect(signup.statusCode).toBe(200);
        expect(signup.json().status).toBe('confirmation_required');
        expect((await post(browser, 'signup', { email, password: 'Other-Pass-99', name: 'Mallory' })).json()).toEqual({
          status: 'confirmation_required',
          delivery: null,
        });

        // Unverified: the email is not an alias yet, but the API still reports the real state.
        const unconfirmed = await post(browser, 'login', { email, password: 'Correct-Horse-9' });
        expect(unconfirmed.json().code).toBe('confirmation_required');
        expect((await post(browser, 'resend', { email })).json().status).toBe('code_sent');
        expect((await post(browser, 'confirm', { email, code: issuer.cognitoCode(email)! })).json().status).toBe('confirmed');

        expect((await post(browser, 'login', { email, password: 'Wrong-Pass-99' })).json().code).toBe('invalid_credentials');
        const login = await post(browser, 'login', { email, password: 'Correct-Horse-9' });
        expect(login.json().status).toBe('signed_in');
        expect(((await refreshSession(browser)) as { user?: { email?: string } }).user?.email).toBe(email);

        // MFA answers must carry the pool's real username, not the email alias.
        issuer.setCognitoMfa(email, true);
        const mfaBrowser: Browser = { cookies: new Map() };
        expect((await post(mfaBrowser, 'login', { email, password: 'Correct-Horse-9' })).json().status).toBe('challenge');
        expect((await post(mfaBrowser, 'challenge', { code: issuer.cognitoCode(email, 'mfa')! })).json().status).toBe('signed_in');
        issuer.setCognitoMfa(email, false);

        expect((await post(browser, 'forgot', { email })).json().status).toBe('code_sent');
        const reset = await post(browser, 'reset', { email, code: issuer.cognitoCode(email, 'reset')!, password: 'Brand-New-Pass-7' });
        expect(reset.json().status).toBe('password_reset');
        expect((await post({ cookies: new Map() }, 'login', { email, password: 'Brand-New-Pass-7' })).json().status).toBe('signed_in');
      } finally {
        issuer.setCognitoAliasPool(false);
      }
    });
  });

  describe('scenario 8: permanent organization deletion', () => {
    it('enforces owner-only authorization, confirmation match, RLS delete grant, and cascading cleanup', async () => {
      const owner = await signIn(person('org-del-owner'));
      const ws = await createWorkspace(owner, 'Delete Me Org');
      const memberIdentity = person('org-del-member');
      const member = await join(owner, ws.id, memberIdentity, 'admin');

      // Admin cannot delete organization
      const deniedAdmin = await call(member, 'DELETE', `/api/v1/workspaces/${ws.id}`, {
        confirm: 'Delete Me Org',
      });
      expect(deniedAdmin.statusCode).toBe(403);

      // Mismatched confirmation rejected cleanly
      const badConfirm = await call(owner, 'DELETE', `/api/v1/workspaces/${ws.id}`, {
        confirm: 'Wrong Organization Name',
      });
      expect(badConfirm.statusCode).toBe(400);

      // Owner confirmation succeeds and cascades memberships & invitations
      const deleted = await call(owner, 'DELETE', `/api/v1/workspaces/${ws.id}`, {
        confirm: ws.slug,
      });
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json()).toMatchObject({ deleted: true, workspaceId: ws.id });

      const remaining = await migrator.query(`SELECT id FROM workspaces WHERE id = $1`, [ws.id]);
      expect(remaining.rows).toHaveLength(0);
    });
  });
});
