import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdTokenInvalidError, IdTokenVerifier } from './id-token-verifier.service.js';
import type { OidcService } from './oidc.service.js';

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('IdTokenVerifier', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = 'test-key-1';
  const issuer = 'https://issuer.example.test/pool';
  const clientId = 'client-123';

  let jwksServer: ReturnType<typeof createServer>;
  let jwksUri = '';

  beforeAll(async () => {
    jwksServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          keys: [{ ...publicJwk, kid, use: 'sig', alg: 'RS256' }],
        }),
      );
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    const addr = jwksServer.address() as AddressInfo;
    jwksUri = `http://127.0.0.1:${addr.port}/jwks.json`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
  });

  function signJwt(claims: Record<string, unknown>, customKid = kid): string {
    const header = base64UrlJson({ alg: 'RS256', kid: customKid });
    const payload = base64UrlJson(claims);
    const sig = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString(
      'base64url',
    );
    return `${header}.${payload}.${sig}`;
  }

  function makeVerifier(): IdTokenVerifier {
    const mockOidc = {
      issuerMetadata: async () => ({ issuer, jwksUri, clientId }),
    } as unknown as OidcService;
    return new IdTokenVerifier(mockOidc);
  }

  it('accepts valid RS256 ID tokens within 5-minute workstation clock skew (126s)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const verifier = makeVerifier();
    const token = signJwt({
      iss: issuer,
      aud: clientId,
      sub: 'user-1',
      email: 'alice@example.test',
      email_verified: true,
      token_use: 'id',
      iat: now + 126,
      exp: now + 3600,
    });
    const profile = await verifier.verify(token);
    expect(profile.subject).toBe('user-1');
    expect(profile.email).toBe('alice@example.test');
  });

  it('still rejects ID tokens issued more than 5 minutes in the future', async () => {
    const now = Math.floor(Date.now() / 1000);
    const verifier = makeVerifier();
    const token = signJwt({
      iss: issuer,
      aud: clientId,
      sub: 'user-1',
      token_use: 'id',
      iat: now + 360,
      exp: now + 3600,
    });
    await expect(verifier.verify(token)).rejects.toThrow(
      new IdTokenInvalidError('issued in the future'),
    );
  });

  it('still rejects expired ID tokens beyond the 5-minute clock skew window', async () => {
    const now = Math.floor(Date.now() / 1000);
    const verifier = makeVerifier();
    const token = signJwt({
      iss: issuer,
      aud: clientId,
      sub: 'user-1',
      token_use: 'id',
      iat: now - 4000,
      exp: now - 360,
    });
    await expect(verifier.verify(token)).rejects.toThrow(
      new IdTokenInvalidError('expired'),
    );
  });
});
