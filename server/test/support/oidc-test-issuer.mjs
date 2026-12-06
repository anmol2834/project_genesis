// Controlled OpenID Connect issuer for local and CI tests. NOT for production.
//
// Implements discovery, JWKS, an auto-approving /authorize (authorization code
// + PKCE S256 only), /token with RS256-signed ID tokens, and a /control API the
// tests use to choose who "signs in" next. Every code is single-use and bound
// to its client, redirect URI, PKCE challenge and nonce, so the API's real
// openid-client validation (issuer, audience, signature, expiry, nonce, state)
// runs exactly as it would against Cognito.
//
// It also emulates the Cognito user-pool JSON API at /cognito (SignUp,
// ConfirmSignUp, InitiateAuth USER_SRP_AUTH (server side of SRP-6a, written
// separately from the API's client) and USER_PASSWORD_AUTH, MFA, forgot/reset,
// RevokeToken) including SECRET_HASH checks, so the password flow can be
// tested without AWS. Codes are read back through /control/cognito-code.
//
// Usage:  node test/support/oidc-test-issuer.mjs [port]
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const b64url = (input) => Buffer.from(input).toString('base64url');

// ---- Server side of Cognito SRP (RFC 5054 3072-bit group, SHA-256) ----
const SRP_N = BigInt(
  '0xFFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
    'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
    '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
    '15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7' +
    'ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200C' +
    'BBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF',
);
const SRP_POOL = 'local'; // the test issuer URL has no user-pool ID in its path
const srpPow = (base, exp, mod) => {
  let r = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
};
const srpPad = (n) => {
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  return /^[89a-f]/i.test(h) ? `00${h}` : h;
};
const srpH = (hex) => BigInt(`0x${createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')}`);
const SRP_K = srpH(srpPad(SRP_N) + srpPad(2n));
const srpVerifier = (userId, password, saltHex) => {
  const inner = createHash('sha256').update(`${SRP_POOL}${userId}:${password}`).digest('hex');
  return srpPow(2n, srpH(srpPad(BigInt(`0x${saltHex}`)) + inner), SRP_N);
};
const SRP_TIMESTAMP_RE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [1-9]\d? \d{2}:\d{2}:\d{2} UTC \d{4}$/;

export async function startOidcTestIssuer(options = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key-1', alg: 'RS256', use: 'sig' };
  const clients = new Map(
    Object.entries(options.clients ?? { 'proxipilot-test-client': { secret: 'proxipilot-test-secret' } }),
  );
  const identities = new Map(); // email -> identity
  const codes = new Map();
  const state = { next: null, deny: false, issued: 0, lastAuthorize: null, revokedTokens: 0, cognitoAliasPool: false };
  const cognitoUsers = new Map(); // username -> { username, sub, email, password, name, confirmed, codes, mfa }
  const cognitoSessions = new Map(); // session -> { username, code }
  const srpChallenges = new Map(); // secret block -> { username, A, B, b, v }
  // Like Cognito: the username always works; a verified email works as an alias.
  const findCognitoUser = (name) =>
    cognitoUsers.get(name) ?? [...cognitoUsers.values()].find((u) => u.confirmed && u.email === name);
  const cognitoUserByEmail = (email) => {
    const all = [...cognitoUsers.values()].filter((u) => u.email === email.toLowerCase());
    return all.find((u) => !u.confirmed) ?? all[0];
  };

  const signIdToken = (identity, clientId, extra = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: issuer,
      aud: clientId,
      sub: identity.sub,
      iat: now,
      exp: now + 300,
      auth_time: now,
      email: identity.email,
      email_verified: identity.emailVerified ?? true,
      name: identity.name,
      ...extra,
    };
    const header = { alg: 'RS256', typ: 'JWT', kid: jwk.kid };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
    const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
  };
  const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
  const mask = (email) => `${email[0]}***@${email.split('@')[1]}`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const readBody = () =>
      new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => (raw += chunk));
        req.on('end', () => resolve(raw));
      });

    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
        scopes_supported: ['openid', 'email', 'profile'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });

    if (url.pathname === '/authorize' || url.pathname === '/signup') {
      const p = url.searchParams;
      state.lastAuthorize = Object.fromEntries(p.entries());
      const redirectUri = p.get('redirect_uri');
      const client = clients.get(p.get('client_id') ?? '');
      if (!client || !redirectUri || p.get('response_type') !== 'code') {
        return json(400, { error: 'invalid_request' });
      }
      if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) {
        return json(400, { error: 'invalid_request', error_description: 'PKCE S256 required' });
      }
      const target = new URL(redirectUri);
      if (state.deny) {
        state.deny = false;
        target.searchParams.set('error', 'access_denied');
        target.searchParams.set('state', p.get('state') ?? '');
        res.writeHead(302, { location: target.toString() });
        return res.end();
      }
      const hint = (p.get('login_hint') ?? '').toLowerCase();
      const identity = state.next ?? identities.get(hint);
      state.next = null;
      if (!identity) return json(400, { error: 'login_required', error_description: 'no test identity' });
      const code = b64url(randomBytes(24));
      codes.set(code, {
        clientId: p.get('client_id'),
        redirectUri,
        nonce: p.get('nonce'),
        challenge: p.get('code_challenge'),
        identity,
        expiresAt: Date.now() + 60_000,
      });
      target.searchParams.set('code', code);
      if (p.get('state')) target.searchParams.set('state', p.get('state'));
      res.writeHead(302, { location: target.toString() });
      return res.end();
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readBody());
      let clientId = form.get('client_id');
      let clientSecret = form.get('client_secret');
      const basic = req.headers.authorization;
      if (basic?.startsWith('Basic ')) {
        const [id, secret] = Buffer.from(basic.slice(6), 'base64').toString().split(':');
        clientId = decodeURIComponent(id);
        clientSecret = decodeURIComponent(secret ?? '');
      }
      const client = clients.get(clientId ?? '');
      if (!client || (client.secret && client.secret !== clientSecret)) {
        return json(401, { error: 'invalid_client' });
      }
      const record = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? ''); // single use, even on failure
      if (
        !record ||
        record.expiresAt < Date.now() ||
        record.clientId !== clientId ||
        record.redirectUri !== form.get('redirect_uri') ||
        form.get('grant_type') !== 'authorization_code'
      ) {
        return json(400, { error: 'invalid_grant' });
      }
      const verifier = form.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (challenge !== record.challenge) {
        return json(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
      }
      const idToken = signIdToken(record.identity, clientId, { nonce: record.nonce ?? undefined });
      state.issued += 1;
      return json(200, {
        access_token: b64url(randomBytes(24)),
        token_type: 'Bearer',
        expires_in: 300,
        id_token: idToken,
      });
    }

    if (url.pathname === '/logout') {
      const back = url.searchParams.get('logout_uri');
      res.writeHead(302, { location: back ?? '/' });
      return res.end();
    }

    // ---- Cognito user-pool API emulation ----
    if (url.pathname === '/cognito' && req.method === 'POST') {
      const target = String(req.headers['x-amz-target'] ?? '').split('.').pop();
      const body = JSON.parse((await readBody()) || '{}');
      const fail = (type, message) => {
        res.writeHead(400, { 'content-type': 'application/x-amz-json-1.1', 'x-amzn-errortype': type });
        res.end(JSON.stringify({ __type: type, message }));
      };
      const ok = (payload) => {
        res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
        res.end(JSON.stringify(payload));
      };
      const client = clients.get(body.ClientId ?? '');
      if (!client) return fail('ResourceNotFoundException', 'User pool client does not exist.');
      const username = String(body.Username ?? body.AuthParameters?.USERNAME ?? body.ChallengeResponses?.USERNAME ?? '').toLowerCase();
      const presentedHash = body.SecretHash ?? body.AuthParameters?.SECRET_HASH ?? body.ChallengeResponses?.SECRET_HASH;
      if (client.secret && target !== 'RevokeToken') {
        const expected = createHmac('sha256', client.secret).update(username + body.ClientId).digest('base64');
        if (presentedHash !== expected) return fail('NotAuthorizedException', `Unable to verify secret hash for client ${body.ClientId}`);
      }
      const user = findCognitoUser(username);
      const tokens = (u) => ({
        AuthenticationResult: {
          IdToken: signIdToken({ sub: u.sub, email: u.email, name: u.name, emailVerified: true }, body.ClientId, { token_use: 'id' }),
          AccessToken: b64url(randomBytes(24)),
          RefreshToken: b64url(randomBytes(24)),
          ExpiresIn: 3600,
          TokenType: 'Bearer',
        },
      });
      // Same outcome for both password flows once the password is proven.
      const afterPassword = (u) => {
        if (!u.confirmed) return fail('UserNotConfirmedException', 'User is not confirmed.');
        if (u.mfa) {
          const session = b64url(randomBytes(48));
          const code = newCode();
          u.codes.mfa = code;
          cognitoSessions.set(session, { username: u.username, code });
          return ok({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: session, ChallengeParameters: { USER_ID_FOR_SRP: u.username } });
        }
        return ok(tokens(u));
      };
      switch (target) {
        case 'SignUp': {
          if (state.cognitoAliasPool && username.includes('@')) {
            return fail('InvalidParameterException', 'Username cannot be of email format, since user pool is configured for email alias.');
          }
          if (cognitoUsers.has(username)) return fail('UsernameExistsException', 'An account with the given email already exists.');
          if (String(body.Password ?? '').length < 8) return fail('InvalidPasswordException', 'Password does not conform to policy: Password not long enough');
          const name = (body.UserAttributes ?? []).find((a) => a.Name === 'name')?.Value ?? null;
          const email = String((body.UserAttributes ?? []).find((a) => a.Name === 'email')?.Value ?? username).toLowerCase();
          const created = { username, salt: randomBytes(16).toString('hex'), sub: randomUUID(), email, password: body.Password, name, confirmed: false, codes: { confirm: newCode() }, mfa: false };
          cognitoUsers.set(username, created);
          return ok({ UserConfirmed: false, UserSub: created.sub, CodeDeliveryDetails: { Destination: mask(email), DeliveryMedium: 'EMAIL', AttributeName: 'email' } });
        }
        case 'ConfirmSignUp': {
          if (!user) return fail('UserNotFoundException', 'Username/client id combination not found.');
          if (user.confirmed) return fail('NotAuthorizedException', 'User cannot be confirmed. Current status is CONFIRMED');
          if (body.ConfirmationCode !== user.codes.confirm) return fail('CodeMismatchException', 'Invalid verification code provided, please try again.');
          if ([...cognitoUsers.values()].some((u) => u !== user && u.confirmed && u.email === user.email)) {
            return fail('AliasExistsException', 'An account with the email already exists.');
          }
          user.confirmed = true;
          delete user.codes.confirm;
          return ok({});
        }
        case 'ResendConfirmationCode': {
          if (!user) return fail('UserNotFoundException', 'Username/client id combination not found.');
          if (user.confirmed) return fail('InvalidParameterException', 'User is already confirmed.');
          user.codes.confirm = newCode();
          return ok({ CodeDeliveryDetails: { Destination: mask(username), DeliveryMedium: 'EMAIL' } });
        }
        case 'InitiateAuth': {
          if (body.AuthFlow === 'USER_SRP_AUTH') {
            const A = BigInt(`0x${body.AuthParameters?.SRP_A || '0'}`);
            if (A % SRP_N === 0n) return fail('InvalidParameterException', 'Invalid SRP_A');
            if (!user) return fail('NotAuthorizedException', 'Incorrect username or password.');
            const v = srpVerifier(user.username, user.password, user.salt);
            const b = BigInt(`0x${randomBytes(128).toString('hex')}`);
            const B = (SRP_K * v + srpPow(2n, b, SRP_N)) % SRP_N;
            const secretBlock = randomBytes(64).toString('base64');
            srpChallenges.set(secretBlock, { username: user.username, A, B, b, v });
            return ok({
              ChallengeName: 'PASSWORD_VERIFIER',
              ChallengeParameters: { SALT: user.salt, SRP_B: B.toString(16), SECRET_BLOCK: secretBlock, USER_ID_FOR_SRP: user.username, USERNAME: user.username },
            });
          }
          if (body.AuthFlow !== 'USER_PASSWORD_AUTH') return fail('InvalidParameterException', 'Unsupported auth flow');
          if (!user || user.password !== body.AuthParameters?.PASSWORD) return fail('NotAuthorizedException', 'Incorrect username or password.');
          return afterPassword(user);
        }
        case 'RespondToAuthChallenge': {
          if (body.ChallengeName === 'PASSWORD_VERIFIER') {
            const r = body.ChallengeResponses ?? {};
            const pending = srpChallenges.get(r.PASSWORD_CLAIM_SECRET_BLOCK ?? '');
            srpChallenges.delete(r.PASSWORD_CLAIM_SECRET_BLOCK ?? '');
            if (!pending || pending.username !== username) return fail('NotAuthorizedException', 'Incorrect username or password.');
            if (!SRP_TIMESTAMP_RE.test(r.TIMESTAMP ?? '')) return fail('InvalidParameterException', 'TIMESTAMP format is invalid');
            const u = srpH(srpPad(pending.A) + srpPad(pending.B));
            const S = srpPow((pending.A * srpPow(pending.v, u, SRP_N)) % SRP_N, pending.b, SRP_N);
            const prk = createHmac('sha256', Buffer.from(srpPad(u), 'hex')).update(Buffer.from(srpPad(S), 'hex')).digest();
            const key = createHmac('sha256', prk).update(Buffer.concat([Buffer.from('Caldera Derived Key'), Buffer.from([1])])).digest().subarray(0, 16);
            const expected = createHmac('sha256', key)
              .update(Buffer.concat([Buffer.from(SRP_POOL), Buffer.from(pending.username), Buffer.from(r.PASSWORD_CLAIM_SECRET_BLOCK, 'base64'), Buffer.from(r.TIMESTAMP)]))
              .digest('base64');
            if (r.PASSWORD_CLAIM_SIGNATURE !== expected) return fail('NotAuthorizedException', 'Incorrect username or password.');
            return afterPassword(cognitoUsers.get(pending.username));
          }
          const pending = cognitoSessions.get(body.Session ?? '');
          if (!pending || pending.username !== username) return fail('NotAuthorizedException', 'Invalid session for the user.');
          if (body.ChallengeResponses?.SOFTWARE_TOKEN_MFA_CODE !== pending.code) return fail('CodeMismatchException', 'Invalid code received for user');
          cognitoSessions.delete(body.Session);
          return ok(tokens(cognitoUsers.get(pending.username)));
        }
        case 'ForgotPassword': {
          if (!user) return fail('UserNotFoundException', 'Username/client id combination not found.');
          user.codes.reset = newCode();
          return ok({ CodeDeliveryDetails: { Destination: mask(username), DeliveryMedium: 'EMAIL' } });
        }
        case 'ConfirmForgotPassword': {
          if (!user || !user.codes.reset) return fail('ExpiredCodeException', 'Invalid code provided, please request a code again.');
          if (body.ConfirmationCode !== user.codes.reset) return fail('CodeMismatchException', 'Invalid verification code provided, please try again.');
          if (String(body.Password ?? '').length < 8) return fail('InvalidPasswordException', 'Password does not conform to policy: Password not long enough');
          user.password = body.Password;
          user.confirmed = true;
          delete user.codes.reset;
          return ok({});
        }
        case 'RevokeToken':
          state.revokedTokens += 1;
          return ok({});
        default:
          return fail('InvalidAction', `Unsupported operation ${target}`);
      }
    }

    // ---- test control API ----
    if (url.pathname === '/control/cognito-code') {
      const user = cognitoUserByEmail(url.searchParams.get('email') ?? '');
      return json(user ? 200 : 404, { code: user?.codes[url.searchParams.get('kind') ?? 'confirm'] ?? null });
    }
    if (url.pathname === '/control/cognito-mfa' && req.method === 'POST') {
      const { email, enabled } = JSON.parse((await readBody()) || '{}');
      const user = cognitoUserByEmail(String(email));
      if (user) user.mfa = enabled !== false;
      return json(user ? 200 : 404, { ok: Boolean(user) });
    }
    if (url.pathname === '/control/identity' && req.method === 'POST') {
      const identity = JSON.parse((await readBody()) || '{}');
      identities.set(String(identity.email).toLowerCase(), identity);
      return json(200, { ok: true });
    }
    if (url.pathname === '/control/next' && req.method === 'POST') {
      state.next = JSON.parse((await readBody()) || 'null');
      return json(200, { ok: true });
    }
    if (url.pathname === '/control/deny' && req.method === 'POST') {
      state.deny = true;
      return json(200, { ok: true });
    }
    if (url.pathname === '/control/state') {
      return json(200, { issued: state.issued, lastAuthorize: state.lastAuthorize, revokedTokens: state.revokedTokens });
    }
    return json(404, { error: 'not_found' });
  });

  await new Promise((resolve) => server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve));
  const address = server.address();
  const issuer = `http://${options.host ?? '127.0.0.1'}:${address.port}`;

  return {
    issuer,
    clientId: [...clients.keys()][0],
    clientSecret: [...clients.values()][0].secret,
    /** Register a person who can sign in (matched by login_hint). */
    addIdentity(identity) {
      identities.set(identity.email.toLowerCase(), identity);
    },
    /** The next /authorize call signs in as this identity. */
    setNext(identity) {
      state.next = identity;
    },
    denyNext() {
      state.deny = true;
    },
    get lastAuthorize() {
      return state.lastAuthorize;
    },
    /** Cognito API emulation endpoint (COGNITO_API_ENDPOINT). */
    get cognitoEndpoint() {
      return `${issuer}/cognito`;
    },
    get revokedTokens() {
      return state.revokedTokens;
    },
    /** Latest emailed code for a Cognito test user: kind = confirm | reset | mfa. */
    cognitoCode(email, kind = 'confirm') {
      return cognitoUserByEmail(email)?.codes[kind] ?? null;
    },
    /** Emulate a pool where email is an alias (email-shaped usernames are rejected). */
    setCognitoAliasPool(enabled = true) {
      state.cognitoAliasPool = enabled;
    },
    setCognitoMfa(email, enabled = true) {
      const user = cognitoUserByEmail(email);
      if (user) user.mfa = enabled;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('oidc-test-issuer.mjs')) {
  const port = Number(process.argv[2] ?? 4555);
  const handle = await startOidcTestIssuer({ port });
  console.log(`OIDC test issuer listening at ${handle.issuer} (client ${handle.clientId})`);
}
