// Real-browser check of the auth + organization flow:
//   browser -> Next (proxy.ts, /api/v1 route handler) -> NestJS API -> Postgres,
//   with a controlled OIDC issuer doing the authorization-code + PKCE redirect.
//
// Prerequisites: `npm run build` here, `npx next build` in ../client, the
// isolated *_test database migrated. Uses ports 3100/4100 unless
// BROWSER_APP_PORT / BROWSER_API_PORT say otherwise.
//
//   AUTHZ_DATABASE_URL=postgresql://proxipilot_app:...@localhost:15432/proxipilot_authz_test \
//   node test/browser/auth-flow.browser.mjs
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';
import { startOidcTestIssuer } from '../support/oidc-test-issuer.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '../..');
const clientDir = path.resolve(serverDir, '../client');
// Defaults avoid the usual dev ports so a running dev server is left alone.
const APP_PORT = Number(process.env.BROWSER_APP_PORT ?? 3100);
const API_PORT = Number(process.env.BROWSER_API_PORT ?? 4100);
const APP = `http://localhost:${APP_PORT}`;
const API = `http://127.0.0.1:${API_PORT}`;

const dbUrl = process.env.AUTHZ_DATABASE_URL;
if (!dbUrl || !new URL(dbUrl).pathname.replace(/^\//, '').endsWith('_test')) {
  throw new Error('Set AUTHZ_DATABASE_URL to an isolated *_test database');
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const children = [];
const fullLog = [];
const secrets = [];
function run(cmd, args, cwd, env) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  const tail = [];
  const keep = (chunk) => {
    fullLog.push(String(chunk));
    tail.push(String(chunk));
    if (tail.length > 40) tail.shift();
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  children.push({ child, tail });
  return { child, tail };
}

async function assertPortFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
  } catch (error) {
    if (error?.cause?.code === 'ECONNREFUSED') return;
  }
  throw new Error(`Port ${port} is already in use; set BROWSER_APP_PORT / BROWSER_API_PORT`);
}
await assertPortFree(APP_PORT);
await assertPortFree(API_PORT);

async function waitFor(url, label, ms = 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`${label} did not start at ${url}`);
}

async function stopAll() {
  await Promise.all(
    children.map(({ child }) => {
      if (child.exitCode !== null) return Promise.resolve();
      if (process.platform !== 'win32') {
        child.kill('SIGTERM');
        return Promise.resolve();
      }
      // Kill the whole tree (shell -> npx -> node) and wait for taskkill to finish.
      return new Promise((resolve) => {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', resolve);
      });
    }),
  );
}

const runId = randomBytes(3).toString('hex');
const owner = { sub: `owner-${runId}`, email: `owner-${runId}@acme.test`, name: 'Olivia Owner', emailVerified: true };
const colleague = { sub: `colleague-${runId}`, email: `colleague-${runId}@acme.test`, name: 'Cole League', emailVerified: true };

const issuer = await startOidcTestIssuer();
issuer.addIdentity(owner);
issuer.addIdentity(colleague);

run('node', ['dist/main.js'], serverDir, {
  NODE_ENV: 'development', // development logging writes every request log line
  HOST: '127.0.0.1',
  PORT: String(API_PORT),
  LOG_LEVEL: 'debug',
  DATABASE_URL: dbUrl,
  APP_ORIGIN: APP,
  API_PUBLIC_ORIGIN: `http://localhost:${API_PORT}`,
  CORS_ORIGINS: APP,
  OIDC_ENABLED: 'true',
  OIDC_ISSUER_URL: issuer.issuer,
  OIDC_CLIENT_ID: issuer.clientId,
  OIDC_CLIENT_SECRET: issuer.clientSecret,
  OIDC_REDIRECT_URI: `${APP}/api/v1/auth/callback`,
  OIDC_GOOGLE_IDENTITY_PROVIDER: 'Google',
  COGNITO_PASSWORD_AUTH_ENABLED: 'true',
  COGNITO_API_ENDPOINT: issuer.cognitoEndpoint,
  SESSION_SECRET: `browser-test-session-secret-${randomBytes(16).toString('hex')}`,
  TRUST_PROXY: 'loopback',
  THROTTLE_LIMIT: '10000',
  AUTH_THROTTLE_LIMIT: '10000',
  INVITATION_THROTTLE_LIMIT: '10000',
  OBSERVE_ENABLED: 'false',
  OTEL_SDK_DISABLED: 'true',
  SWAGGER_ENABLED: 'false',
});
run('npx', ['next', 'start', '-p', String(APP_PORT)], clientDir, {
  API_INTERNAL_ORIGIN: API,
  TRUSTED_PROXY_HOPS: '0',
});

let browser;
try {
  await waitFor(`${API}/health`, 'API');
  await waitFor(`${APP}/login`, 'Next');
  browser = await chromium.launch();

  // ---------- 1. Owner: deep link while signed out -> login ----------
  const ownerCtx = await browser.newContext();
  const page = await ownerCtx.newPage();
  await page.goto(`${APP}/w/does-not-matter`);
  check('signed-out workspace link redirects to login with returnTo', page.url().startsWith(`${APP}/login?returnTo=`), page.url());

  // ---------- 2. Owner signs in (OIDC code + PKCE through the Next proxy) ----------
  let callbackSetCookies = 0;
  page.on('response', async (res) => {
    if (res.url().includes('/api/v1/auth/callback')) {
      const headers = await res.headersArray();
      callbackSetCookies = headers.filter((h) => h.name.toLowerCase() === 'set-cookie').length;
    }
  });
  await page.goto(`${APP}/login`);
  await page.getByPlaceholder('Work email').fill(owner.email);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL(/\/onboarding/, { timeout: 30_000 });
  check('new owner with no memberships lands on onboarding', true, new URL(page.url()).pathname);
  check('callback response carried multiple Set-Cookie headers through the proxy', callbackSetCookies >= 2, `count=${callbackSetCookies}`);
  const authorize = issuer.lastAuthorize ?? {};
  check('authorize request used PKCE S256, state and nonce', authorize.code_challenge_method === 'S256' && Boolean(authorize.state) && Boolean(authorize.nonce));
  check('Google button federates through the provider (identity_provider=Google)', authorize.identity_provider === 'Google');
  check('authorize request used the exact registered callback', authorize.redirect_uri === `${APP}/api/v1/auth/callback`);

  const cookies = await ownerCtx.cookies(APP);
  const session = cookies.find((c) => c.name === 'proxipilot_session');
  check('session cookie is HttpOnly, SameSite=Lax, host-only', Boolean(session && session.httpOnly && session.sameSite === 'Lax' && !session.domain.startsWith('.')), JSON.stringify(session && { httpOnly: session.httpOnly, sameSite: session.sameSite, domain: session.domain }));
  check('login transaction cookie cleared after callback', !cookies.some((c) => c.name === 'proxipilot_login'));
  const sessionBody = await page.evaluate(() => fetch('/api/v1/auth/session').then((r) => r.text()));
  if (session) secrets.push(session.value);
  check('session API body never includes the session handle', Boolean(session) && !sessionBody.includes(session.value));

  // ---------- 3. Create the organization ----------
  const companyA = `Acme Tools ${runId}`;
  await page.getByPlaceholder('Your name').fill(owner.name);
  await page.getByPlaceholder('Company name').fill(companyA);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await page.getByText('Choose whether your company is product-based or service-based.').waitFor({ timeout: 10_000 });
  check('workspace creation requires a business type', page.url().includes('/onboarding'));
  await page.getByTestId('business-type-product').click();
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await page.waitForURL(/\/w\/[^/]+$/, { timeout: 30_000 });
  const slugA = new URL(page.url()).pathname.split('/')[2];
  check('workspace created and opened', Boolean(slugA), slugA);
  const storage = await page.evaluate(() => {
    const dump = (store) => Object.fromEntries(Object.keys(store).map((key) => [key, store.getItem(key)]));
    return { local: dump(localStorage), session: dump(sessionStorage) };
  });
  const storageText = JSON.stringify(storage);
  check('no session handle or profile in browser storage', !storageText.includes(session.value) && !Object.keys(storage.local).some((k) => k.startsWith('proxipilot:')), Object.keys(storage.local).concat(Object.keys(storage.session)).join(',') || 'empty');

  // ---------- 4. Owner sees their role and invites a colleague ----------
  await page.getByRole('button', { name: owner.name }).first().click();
  const roleText = await page.getByTestId('workspace-role').first().textContent();
  check('owner role comes from the server', roleText?.includes('Owner') ?? false, roleText ?? '');
  await page.getByRole('button', { name: 'Invite team member' }).first().click();
  await page.getByLabel('Invitee work email').fill(colleague.email);
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const inviteUrl = await page.getByTestId('invite-url').inputValue({ timeout: 15_000 });
  secrets.push(inviteUrl.split('#token=')[1] ?? '');
  check('invitation link issued once, token in the fragment', /\/invite#token=[A-Za-z0-9_-]{43}$/.test(inviteUrl));
  await page.getByRole('button', { name: 'Close team members dialog' }).click();

  const wsA = await page.evaluate(() => fetch('/api/v1/me/workspaces').then((r) => r.json()));
  const workspaceAId = (wsA.data ?? wsA).workspaces.find((w) => w.slug === slugA)?.id;

  // ---------- 5. Owner signs out (durable, CSRF-protected) ----------
  await page.getByRole('button', { name: owner.name }).first().click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await page.waitForURL(/\/login\?signedOut=1/, { timeout: 15_000 });
  check('sign-out lands on login with a signed-out notice', true);
  const afterLogout = await page.evaluate(() => fetch('/api/v1/auth/session').then((r) => r.json()));
  check('server session is gone after sign-out', (afterLogout.data ?? afterLogout).authenticated === false);
  await page.goto(`${APP}/w/${slugA}`);
  check('workspace is not reachable after sign-out', page.url().startsWith(`${APP}/login`));

  // ---------- 6. Colleague opens the invite, signs in, accepts ----------
  const colleagueCtx = await browser.newContext();
  const cpage = await colleagueCtx.newPage();
  await cpage.goto(inviteUrl);
  await cpage.getByText('Sign in to accept').click();
  await cpage.waitForURL(/\/login/);
  await cpage.getByPlaceholder('Work email').fill(colleague.email);
  await cpage.getByRole('button', { name: 'Continue with Google' }).click();
  await cpage.waitForURL(/\/invite/, { timeout: 30_000 });
  check('invite link survives the login round-trip', cpage.url().includes('#token='));
  await cpage.getByRole('button', { name: 'Accept invitation' }).click();
  await cpage.waitForURL(new RegExp(`/w/${slugA}$`), { timeout: 30_000 });
  check('colleague joins the inviting workspace', true);
  await cpage.getByRole('button', { name: colleague.name }).first().click();
  const cRole = await cpage.getByTestId('workspace-role').first().textContent();
  check('colleague sees the Member role', cRole?.includes('Member') ?? false, cRole ?? '');
  check('member does not get the invite control', (await cpage.getByRole('button', { name: 'Invite team member' }).count()) === 0);
  await cpage.keyboard.press('Escape');

  const reuse = await cpage.evaluate(
    async (token) => {
      const s = await fetch('/api/v1/auth/session').then((r) => r.json());
      const headers = { 'content-type': 'application/json', 'x-csrf-token': (s.data ?? s).csrfToken };
      const body = JSON.stringify({ token });
      const preview = await fetch('/api/v1/invitations/preview', { method: 'POST', headers, body }).then((r) => r.json());
      const again = await fetch('/api/v1/invitations/accept', { method: 'POST', headers, body });
      return { preview, againStatus: again.status };
    },
    inviteUrl.split('#token=')[1],
  );
  check('invitation shows as accepted after use', JSON.stringify(reuse.preview).includes('"accepted"'), JSON.stringify(reuse.preview).slice(0, 120));
  check('re-accepting by the same member is idempotent', reuse.againStatus === 200 || reuse.againStatus === 201, `status=${reuse.againStatus}`);

  // ---------- 7. Two tabs, two companies, different roles ----------
  const companyB = `Beta Works ${runId}`;
  const tabB = await colleagueCtx.newPage();
  await tabB.goto(`${APP}/onboarding`);
  await tabB.getByPlaceholder('Company name').fill(companyB);
  await tabB.getByTestId('business-type-service').click();
  await tabB.getByRole('button', { name: /Create workspace/ }).click();
  await tabB.waitForURL(/\/w\/[^/]+$/, { timeout: 30_000 });
  await cpage.reload();
  await cpage.getByRole('button', { name: colleague.name }).first().click();
  const roleTabA = await cpage.getByTestId('workspace-role').first().textContent();
  await tabB.getByRole('button', { name: colleague.name }).first().click();
  const roleTabB = await tabB.getByTestId('workspace-role').first().textContent();
  check('tab A stays Member in company A while tab B is Owner in company B', Boolean(roleTabA?.includes(companyA) && roleTabA.includes('Member') && roleTabB?.includes(companyB) && roleTabB.includes('Owner')), `${roleTabA} | ${roleTabB}`);

  // ---------- 8. Failed callback ----------
  const failCtx = await browser.newContext();
  const fpage = await failCtx.newPage();
  issuer.denyNext();
  await fpage.goto(`${APP}/login`);
  await fpage.getByRole('button', { name: 'Continue with Google' }).click();
  await fpage.waitForURL(/\/login\?error=/, { timeout: 30_000 });
  check('denied sign-in returns to login with a provider error', fpage.url().includes('error=provider_denied'), fpage.url());

  // ---------- 9. Owner signs back in via deep link, removes the colleague mid-session ----------
  await page.goto(`${APP}/w/${slugA}/diagnostics`);
  await page.waitForURL(/\/login\?returnTo=/);
  await page.getByPlaceholder('Work email').fill(owner.email);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL(new RegExp(`/w/${slugA}/diagnostics$`), { timeout: 30_000 });
  check('deep link is preserved through login', true);
  const removal = await page.evaluate(
    async ({ workspaceId, email }) => {
      const s = await fetch('/api/v1/auth/session').then((r) => r.json());
      const csrf = (s.data ?? s).csrfToken;
      const members = await fetch(`/api/v1/workspaces/${workspaceId}/members`).then((r) => r.json());
      const target = (members.data ?? members).find((m) => m.email === email);
      const res = await fetch(`/api/v1/workspaces/${workspaceId}/members/${target.userId}`, { method: 'DELETE', headers: { 'x-csrf-token': csrf } });
      const noCsrf = await fetch(`/api/v1/workspaces/${workspaceId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
      return { status: res.status, noCsrf: noCsrf.status };
    },
    { workspaceId: workspaceAId, email: colleague.email },
  );
  check('owner removes the colleague', removal.status === 200, `status=${removal.status}`);
  check('cookie-authenticated mutation without CSRF token is rejected', removal.noCsrf === 403, `status=${removal.noCsrf}`);
  await cpage.reload();
  check('removed colleague loses company A on the next request', (await cpage.getByText('Workspace unavailable').count()) > 0);
  await tabB.reload();
  await tabB.getByRole('button', { name: colleague.name }).first().click();
  const stillB = await tabB.getByTestId('workspace-role').first().textContent();
  check('removal in A does not affect ownership of B', stillB?.includes('Owner') ?? false, stillB ?? '');
  // ---------- 10. Email + password: sign-up, verification, sign-in, reset ----------
  const pwEmail = `pat-${runId}@acme.test`;
  const pwPass = `Strong-Pass-${runId}-9`;
  const pwNewPass = `Newer-Pass-${runId}-7`;
  const companyC = `Gamma Supplies ${runId}`;
  secrets.push(pwPass, pwNewPass);
  const pwCtx = await browser.newContext();
  const ppage = await pwCtx.newPage();
  await ppage.goto(`${APP}/signup`);
  check('sign-up asks only for email and password', (await ppage.getByPlaceholder('Company name').count()) === 0 && (await ppage.getByPlaceholder('Full name').count()) === 0);
  await ppage.getByPlaceholder('Work email').fill(pwEmail);
  await ppage.getByPlaceholder('Create password').fill(pwPass);
  await ppage.getByRole('checkbox').check();
  await ppage.getByRole('button', { name: /Create account/ }).click();
  await ppage.getByPlaceholder('Verification code').waitFor({ timeout: 15_000 });
  check('password sign-up asks for the emailed verification code', true);
  await ppage.getByPlaceholder('Verification code').fill(issuer.cognitoCode(pwEmail) ?? '');
  const verifyStarted = Date.now();
  await ppage.getByRole('button', { name: /Verify and continue/ }).click();
  await ppage.waitForURL(/\/onboarding/, { timeout: 30_000 });
  check('verified sign-up opens "Create your workspace"', true, `${Date.now() - verifyStarted}ms`);
  await ppage.getByPlaceholder('Your name').fill('Pat Password');
  await ppage.getByPlaceholder('Company name').fill(companyC);
  await ppage.getByTestId('business-type-service').click();
  await ppage.getByRole('button', { name: /Create workspace/ }).click();
  await ppage.waitForURL(/\/w\/[^/]+$/, { timeout: 30_000 });
  const slugC = new URL(ppage.url()).pathname.split('/')[2];
  check('workspace setup opens the new workspace', Boolean(slugC) && slugC.startsWith('gamma-supplies'), slugC);
  const pwWorkspaces = await ppage.evaluate(() => fetch('/api/v1/me/workspaces').then((r) => r.json()));
  check('exactly one service-based workspace, named as entered', pwWorkspaces.workspaces.length === 1 && pwWorkspaces.workspaces[0].name === companyC && pwWorkspaces.workspaces[0].businessType === 'service', JSON.stringify(pwWorkspaces.workspaces.map((w) => [w.name, w.businessType])));
  await ppage.goto(`${APP}/w/${slugC}/knowledge`);
  await ppage.getByRole('heading', { name: 'Service Catalog' }).first().waitFor({ timeout: 15_000 });
  check('knowledge page is tailored to a service business', (await ppage.getByText('Service-based').count()) > 0);
  const pwStorage = await ppage.evaluate(() => JSON.stringify({ ...Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])), ...Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])) }));
  const pwCookieNames = (await pwCtx.cookies(APP)).map((c) => c.name);
  check('no provider tokens or passwords in browser storage or cookies', !pwStorage.includes('eyJ') && !pwStorage.includes(pwPass) && pwCookieNames.every((n) => n === 'proxipilot_session'), pwCookieNames.join(','));

  await ppage.getByRole('button', { name: 'Pat Password' }).first().click();
  await ppage.getByRole('button', { name: 'Sign out' }).first().click();
  await ppage.waitForURL(/\/login\?signedOut=1/, { timeout: 15_000 });
  await ppage.getByPlaceholder('Work email').fill(pwEmail);
  await ppage.getByPlaceholder('Password', { exact: true }).fill('Wrong-Password-1');
  await ppage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await ppage.getByText('Incorrect email or password.').waitFor({ timeout: 15_000 });
  check('wrong password shows a generic error and no session', (await ppage.evaluate(() => fetch('/api/v1/auth/session').then((r) => r.json()))).authenticated === false);

  await ppage.getByRole('link', { name: 'Forgot password?' }).click();
  await ppage.waitForURL(/\/forgot-password/);
  await ppage.getByRole('button', { name: 'Send reset code' }).click();
  await ppage.getByPlaceholder('Reset code').waitFor({ timeout: 15_000 });
  await ppage.getByPlaceholder('Reset code').fill(issuer.cognitoCode(pwEmail, 'reset') ?? '');
  await ppage.getByPlaceholder('New password').fill(pwNewPass);
  await ppage.getByRole('button', { name: /Update password/ }).click();
  await ppage.waitForURL(new RegExp(`/w/${slugC}$`), { timeout: 30_000 });
  check('password reset signs straight back in to the workspace', true);

  const freshCtx = await browser.newContext();
  const npage = await freshCtx.newPage();
  await npage.goto(`${APP}/login?returnTo=${encodeURIComponent(`/w/${slugC}`)}`);
  await npage.getByPlaceholder('Work email').fill(pwEmail);
  await npage.getByPlaceholder('Password', { exact: true }).fill(pwPass);
  await npage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await npage.getByText('Incorrect email or password.').waitFor({ timeout: 15_000 });
  await npage.getByPlaceholder('Password', { exact: true }).fill(pwNewPass);
  await npage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await npage.waitForURL(new RegExp(`/w/${slugC}$`), { timeout: 30_000 });
  check('old password stops working; new password signs in to the deep link', true);

  const logText = fullLog.join('');
  check('API and Next logs contain no session handles, invitation tokens or passwords', secrets.every((value) => value && !logText.includes(value)), `${logText.length} log bytes scanned`);
} catch (error) {
  check('browser flow completed', false, error instanceof Error ? error.message : String(error));
  for (const { tail } of children) console.error(tail.join('').slice(-3000));
} finally {
  await browser?.close();
  await stopAll();
  await issuer.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
process.exit(failed.length ? 1 : 0);
