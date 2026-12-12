import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { OidcService, profileFromClaims, type OidcIdentityProfile } from './oidc.service.js';

// Standard 5-minute clock-skew budget (absorbs moderate workstation NTP drift while rejecting far-future/expired tokens).
const CLOCK_SKEW_SECONDS = 300;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_MIN_REFRESH_MS = 30_000;

export class IdTokenInvalidError extends Error {
  constructor(reason: string) {
    super(`ID token rejected: ${reason}`);
    this.name = 'IdTokenInvalidError';
  }
}

interface JwkSet {
  keys: Map<string, KeyObject>;
  fetchedAt: number;
}

function decodeSegment(segment: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new IdTokenInvalidError('malformed segment');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Verifies ID tokens that the API receives directly from the identity provider
 * (Cognito password sign-in), with the same rules the redirect flow applies:
 * RS256 signature against the issuer's published JWKS, exact issuer, audience
 * equal to our client ID, `token_use=id` when present, and expiry.
 */
@Injectable()
export class IdTokenVerifier {
  private readonly logger = new Logger(IdTokenVerifier.name);
  private jwks: JwkSet | null = null;
  private loading: Promise<JwkSet> | null = null;

  constructor(@Inject(OidcService) private readonly oidc: OidcService) {}

  private async fetchJwks(jwksUri: string): Promise<JwkSet> {
    const response = await fetch(jwksUri, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      throw new ServiceUnavailableException(`JWKS fetch failed (${response.status})`);
    }
    const body = (await response.json()) as { keys?: Array<Record<string, unknown>> };
    const keys = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      if (jwk.use !== undefined && jwk.use !== 'sig') continue;
      try {
        keys.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      } catch (error) {
        this.logger.warn({ err: error }, 'Skipping unusable JWK');
      }
    }
    return { keys, fetchedAt: Date.now() };
  }

  private async keyFor(kid: string, jwksUri: string): Promise<KeyObject | undefined> {
    const now = Date.now();
    const stale = !this.jwks || now - this.jwks.fetchedAt > JWKS_TTL_MS;
    const unknownKid = this.jwks && !this.jwks.keys.has(kid) && now - this.jwks.fetchedAt > JWKS_MIN_REFRESH_MS;
    if (stale || unknownKid) {
      if (!this.loading) {
        this.loading = this.fetchJwks(jwksUri).finally(() => {
          this.loading = null;
        });
      }
      try {
        this.jwks = await this.loading;
      } catch (error) {
        // Keep serving the previous key set if a refresh fails.
        if (!this.jwks) throw error;
        this.logger.warn({ err: error }, 'JWKS refresh failed; using cached keys');
      }
    }
    return this.jwks?.keys.get(kid);
  }

  async verify(idToken: string): Promise<OidcIdentityProfile> {
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new IdTokenInvalidError('not a compact JWS');
    const [headerB64, payloadB64, signatureB64] = parts;
    const header = decodeSegment(headerB64);
    if (header.alg !== 'RS256') throw new IdTokenInvalidError('unexpected algorithm');
    if (typeof header.kid !== 'string') throw new IdTokenInvalidError('missing key id');

    const { issuer, jwksUri, clientId } = await this.oidc.issuerMetadata();
    const key = await this.keyFor(header.kid, jwksUri);
    if (!key) throw new IdTokenInvalidError('unknown signing key');

    const signatureValid = verifySignature(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      key,
      Buffer.from(signatureB64, 'base64url'),
    );
    if (!signatureValid) throw new IdTokenInvalidError('bad signature');

    const claims = decodeSegment(payloadB64);
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer) throw new IdTokenInvalidError('issuer mismatch');
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audience.includes(clientId)) throw new IdTokenInvalidError('audience mismatch');
    if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId) {
      throw new IdTokenInvalidError('authorized party mismatch');
    }
    if (claims.token_use !== undefined && claims.token_use !== 'id') {
      throw new IdTokenInvalidError('not an ID token');
    }
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS <= now) {
      throw new IdTokenInvalidError('expired');
    }
    if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > now) {
      throw new IdTokenInvalidError('issued in the future');
    }
    return profileFromClaims(claims);
  }
}
