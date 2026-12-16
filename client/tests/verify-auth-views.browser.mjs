import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(clientDir, '..');
const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));

const esbuild = serverRequire('esbuild');
const { chromium } = serverRequire('playwright');

function makeBrowserHarnessPlugin() {
  return {
    name: 'auth-browser-harness',
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const sub = args.path.slice(2);
        return build.resolve(path.join(clientDir, sub), {
          kind: args.kind,
          resolveDir: clientDir,
        });
      });

      build.onResolve({ filter: /\.module\.s?css$/ }, (args) => {
        const resolved = path.isAbsolute(args.path)
          ? args.path
          : path.resolve(args.resolveDir, args.path);
        return { path: resolved, namespace: 'css-module' };
      });
      build.onLoad({ filter: /.*/, namespace: 'css-module' }, () => ({
        contents: 'export default new Proxy({}, { get(_t, prop) { return String(prop); } });',
        loader: 'js',
      }));

      build.onResolve({ filter: /^next\/navigation$/ }, () => ({
        path: 'next-navigation-stub',
        namespace: 'next-nav-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'next-nav-stub' }, () => ({
        contents: `
          export function useRouter() {
            return {
              push(url) { window.__navCalls.push({ kind: 'push', url }); },
              replace(url) { window.__navCalls.push({ kind: 'replace', url }); },
              refresh() {},
              back() {},
            };
          }
          export function usePathname() { return window.location.pathname; }
          export function useSearchParams() { return new URLSearchParams(window.location.search); }
        `,
        loader: 'js',
      }));

      build.onResolve({ filter: /^next\/link$/ }, () => ({
        path: 'next-link-stub',
        namespace: 'next-link-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'next-link-stub' }, () => ({
        contents: `
          import * as React from 'react';
          export default function Link({ href, children, prefetch: _prefetch, replace: _replace, scroll: _scroll, shallow: _shallow, ...rest }) {
            return React.createElement('a', { href, ...rest }, children);
          }
        `,
        loader: 'js',
        resolveDir: clientDir,
      }));

      build.onResolve({ filter: /^next\/image$/ }, () => ({
        path: 'next-image-stub',
        namespace: 'next-image-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'next-image-stub' }, () => ({
        contents: `
          import * as React from 'react';
          export default function Image({ alt = '', priority: _priority, unoptimized: _unoptimized, fill: _fill, src, ...rest }) {
            const url = typeof src === 'string' ? src : (src && src.src) || '';
            return React.createElement('img', { alt, src: url, ...rest });
          }
        `,
        loader: 'js',
        resolveDir: clientDir,
      }));
    },
  };
}

const buildResult = await esbuild.build({
  stdin: {
    contents: `
      import * as React from 'react';
      import { createRoot } from 'react-dom/client';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import { LoginClientView } from './components/auth/LoginClientView.tsx';
      import { SignupClientView } from './components/auth/SignupClientView.tsx';
      import { InviteClientView } from './components/auth/InviteClientView.tsx';

      window.__navCalls = [];
      window.__renderAuthView = function(view) {
        const container = document.getElementById('root');
        if (window.__activeRoot) window.__activeRoot.unmount();
        const qc = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const comp = view === 'login'
          ? React.createElement(LoginClientView)
          : view === 'signup'
            ? React.createElement(SignupClientView)
            : React.createElement(InviteClientView);
        const root = createRoot(container);
        window.__activeRoot = root;
        root.render(React.createElement(QueryClientProvider, { client: qc }, comp));
      };
    `,
    resolveDir: clientDir,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  define: {
    'process.env.NEXT_PUBLIC_API_BASE_PATH': '""',
  },
  loader: { '.jpg': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
  nodePaths: [path.join(clientDir, 'node_modules')],
  plugins: [makeBrowserHarnessPlugin()],
});

const bundleJs = buildResult.outputFiles[0].text;
const validToken = 'A'.repeat(43);

let loginScenario = 'unconfirmed_sent';
let signupScenario = 'fresh_delivery';
let inviteAcceptCalls = 0;
let inviteSignedIn = false;
const requestLog = [];

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
  let raw = '';
  req.on('data', (c) => (raw += c));
  await new Promise((r) => req.on('end', r));
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  if (reqUrl.pathname === '/harness.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    return;
  }
  if (reqUrl.pathname === '/bundle.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
    res.end(bundleJs);
    return;
  }
  if (reqUrl.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  requestLog.push(`${req.method} ${reqUrl.pathname}`);

  if (reqUrl.pathname === '/api/v1/auth/config') {
    return json(200, {
      oidcEnabled: true,
      googleEnabled: false,
      signupEnabled: true,
      passwordEnabled: true,
      passwordMinLength: 8,
      passwordResetUrl: null,
      rememberMe: { idleSeconds: 604800, absoluteSeconds: 2592000 },
    });
  }
  if (reqUrl.pathname === '/api/v1/auth/session') {
    return json(200, {
      authenticated: inviteSignedIn,
      oidcEnabled: true,
      user: inviteSignedIn
        ? { id: 'user-1', email: 'member@acme.test', emailVerified: true, displayName: 'Member' }
        : null,
      csrfToken: 'csrf-test',
    });
  }
  if (reqUrl.pathname === '/api/v1/auth/password/login') {
    if (loginScenario === 'unconfirmed_sent') {
      return json(403, {
        statusCode: 403,
        error: 'Forbidden',
        code: 'confirmation_required',
        message: 'Verify your email to finish signing up. We sent a fresh verification code to your email.',
      });
    }
    if (loginScenario === 'unconfirmed_rate_limited') {
      return json(403, {
        statusCode: 403,
        error: 'Forbidden',
        code: 'confirmation_required',
        message:
          'Verify your email to finish signing up. Cognito temporarily rate-limited sending another code — check your inbox for an earlier code or click Resend in a moment.',
      });
    }
    if (loginScenario === 'invite_signed_in') {
      inviteSignedIn = true;
      return json(200, { status: 'signed_in', redirectTo: '/invite' });
    }
    return json(401, { statusCode: 401, error: 'Unauthorized', code: 'invalid_credentials', message: 'Incorrect email or password.' });
  }
  if (reqUrl.pathname === '/api/v1/auth/password/resend') {
    return json(200, { status: 'code_sent' });
  }
  if (reqUrl.pathname === '/api/v1/auth/password/signup') {
    if (signupScenario === 'existing_null_delivery') {
      return json(200, { status: 'confirmation_required', delivery: null });
    }
    return json(200, { status: 'confirmation_required', delivery: 's***@acme.test' });
  }
  if (reqUrl.pathname === '/api/v1/auth/password/confirm') {
    return json(200, { status: 'confirmed' });
  }
  if (reqUrl.pathname === '/api/v1/invitations/preview') {
    return json(200, {
      status: 'pending',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      role: 'member',
      invitedEmail: 'member@acme.test',
      verifiedEmail: inviteSignedIn ? 'member@acme.test' : null,
      workspace: { name: 'Acme Ops', slug: 'acme-ops' },
      callerSession: {
        signedIn: inviteSignedIn,
        email: inviteSignedIn ? 'member@acme.test' : null,
        emailVerified: inviteSignedIn,
        matchesInvitedEmail: inviteSignedIn,
      },
    });
  }
  if (reqUrl.pathname === '/api/v1/invitations/accept') {
    inviteAcceptCalls += 1;
    return json(200, { workspace: { id: 'ws-1', slug: 'acme-ops', name: 'Acme Ops' }, role: 'member', alreadyAccepted: false });
  }
  return json(404, { error: 'not_found' });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const browser = await chromium.launch({ headless: true });
const pageErrors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // 1) Login: unconfirmed account sees automatic confirmation message & cooldown after manual resend
  await page.goto(`${baseUrl}/harness.html`);
  await page.evaluate(() => window.__renderAuthView('login'));
  await page.getByPlaceholder('Work email').fill('unconfirmed@acme.test');
  await page.getByPlaceholder('Password').fill('Correct-Horse-9');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('We sent a verification code to unconfirmed@acme.test.').waitFor({ timeout: 5000 });
  const resendBtn = page.getByRole('button', { name: /Resend code/ });
  await resendBtn.click();
  await page.getByText(/Resend code \(\d+s\)/).waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('button', { name: /Resend code/ }).isDisabled(), true);

  // 2) Login: rate-limited resend must NOT claim "We sent a verification code"
  loginScenario = 'unconfirmed_rate_limited';
  await page.goto(`${baseUrl}/harness.html`);
  await page.evaluate(() => window.__renderAuthView('login'));
  await page.getByPlaceholder('Work email').fill('unconfirmed@acme.test');
  await page.getByPlaceholder('Password').fill('Correct-Horse-9');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText(/Cognito temporarily rate-limited/i).waitFor({ timeout: 5000 });
  assert.equal(await page.getByText(/We sent a verification code/i).count(), 0);

  // 3) Signup: verified email + wrong prior password redirects to /login?verified=1 cleanly
  signupScenario = 'existing_null_delivery';
  loginScenario = 'wrong_password';
  await page.goto(`${baseUrl}/harness.html`);
  await page.evaluate(() => window.__renderAuthView('signup'));
  await page.getByPlaceholder('Work email').fill('retry@acme.test');
  await page.getByPlaceholder('Create password').fill('New-Strong-9');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /Create account/ }).click();
  await page.getByText(/If retry@acme\.test needs verification/i).waitFor({ timeout: 5000 });
  await page.getByPlaceholder('Verification code').fill('123456');
  await page.getByRole('button', { name: /Verify and continue/ }).click();
  await page.waitForFunction(() => window.__navCalls.some((c) => c.url.includes('verified=1')));

  // 4) Invite: Create account when user is ALREADY confirmed with same password signs in and accepts ONCE
  loginScenario = 'invite_signed_in';
  await page.goto(`${baseUrl}/harness.html#token=${validToken}`);
  await page.evaluate(() => window.__renderAuthView('invite'));
  await page.getByText('Organization:').waitFor({ timeout: 5000 });
  const lockedEmail = await page.locator('#invite-locked-email').inputValue();
  assert.equal(lockedEmail, 'member@acme.test');
  await page.getByPlaceholder('Create your personal password').click();
  await page.getByPlaceholder('Create your personal password').fill('Existing-Pass-9');
  await page.getByPlaceholder('Confirm your password').click();
  await page.getByPlaceholder('Confirm your password').fill('Existing-Pass-9');
  await page.getByRole('button', { name: /Create Account & Continue/ }).click();
  await page.waitForFunction(() => window.__navCalls.some((c) => c.url === '/w/acme-ops'));
  await page.waitForTimeout(100);
  assert.equal(inviteAcceptCalls, 1, `Expected single accept call, got ${inviteAcceptCalls}`);

  assert.deepEqual(pageErrors, []);
  console.log(
    JSON.stringify(
      {
        status: 'PASSED',
        checks: [
          'login_unconfirmed_auto_code_notice_and_resend_cooldown',
          'login_rate_limited_resend_honest_error',
          'signup_verified_password_mismatch_redirects_to_login',
          'invite_locked_email_and_single_accept',
        ],
        inviteAcceptCalls,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  server.close();
}
