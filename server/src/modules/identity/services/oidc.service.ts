import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as client from 'openid-client';
import type { AuthConfig } from '../../../config/auth.config.js';

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface OidcIdentityProfile {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
}

export interface AuthorizationOptions {
  intent: 'login' | 'signup';
  provider?: 'google';
  loginHint?: string;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** Normalizes validated ID-token claims into the profile ProxiPilot stores. */
export function profileFromClaims(claims: Record<string, unknown>): OidcIdentityProfile {
  if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.iss !== 'string' || !claims.iss) {
    throw new Error('ID token is missing sub or iss');
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null;
  const verifiedClaim = claims.email_verified;
  const emailVerified = email !== null && (verifiedClaim === true || verifiedClaim === 'true');
  const name =
    typeof claims.name === 'string' && claims.name.trim()
      ? claims.name.trim()
      : [claims.given_name, claims.family_name]
          .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
          .join(' ') || null;
  return {
    issuer: claims.iss,
    subject: claims.sub,
    email,
    emailVerified,
    displayName: name ? name.slice(0, 120) : null,
  };
}

/**
 * Server-side OIDC client (authorization code + PKCE S256). openid-client
 * validates issuer, audience, signature, expiry, state and nonce.
 */
@Injectable()
export class OidcService {
  private readonly logger = new Logger(OidcService.name);
  private cachedConfig: client.Configuration | null = null;
  private discovering: Promise<client.Configuration> | null = null;

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

  private get auth(): AuthConfig {
    return this.configService.getOrThrow<AuthConfig>('auth');
  }

  get isEnabled(): boolean {
    return this.auth.oidcEnabled;
  }

  get googleEnabled(): boolean {
    return this.isEnabled && Boolean(this.auth.oidcGoogleIdentityProvider);
  }

  resetDiscoveryCache(): void {
    this.cachedConfig = null;
    this.discovering = null;
  }

  async getConfiguration(): Promise<client.Configuration> {
    if (!this.isEnabled) {
      throw new ServiceUnavailableException('OIDC authentication is disabled in this environment');
    }
    if (this.cachedConfig) return this.cachedConfig;
    if (!this.discovering) {
      this.discovering = this.discover().finally(() => {
        this.discovering = null;
      });
    }
    return this.discovering;
  }

  private async discover(): Promise<client.Configuration> {
    const { oidcIssuerUrl, oidcClientId, oidcClientSecret } = this.auth;
    const nodeEnv = this.configService.get<string>('app.nodeEnv', 'development');
    if (!oidcIssuerUrl || !oidcClientId) {
      throw new ServiceUnavailableException('OIDC issuer or client is missing');
    }
    const clientAuth =
      oidcClientSecret && !oidcClientSecret.startsWith('REPLACE_ME')
        ? client.ClientSecretPost(oidcClientSecret)
        : client.None();
    const options =
      nodeEnv !== 'production' && oidcIssuerUrl.startsWith('http://')
        ? { execute: [client.allowInsecureRequests] }
        : undefined;
    const config = await client.discovery(
      new URL(oidcIssuerUrl),
      oidcClientId,
      { [client.clockTolerance]: 300 },
      clientAuth,
      options,
    );
    this.cachedConfig = config;
    return config;
  }

  private get redirectUri(): string {
    const redirectUri = this.auth.oidcRedirectUri;
    if (!redirectUri) {
      throw new ServiceUnavailableException('OIDC_REDIRECT_URI is not configured');
    }
    return redirectUri;
  }

  async buildAuthorizationRequest(options: AuthorizationOptions): Promise<AuthorizationRequest> {
    const config = await this.getConfiguration();
    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = client.randomState();
    const nonce = client.randomNonce();

    const params: Record<string, string> = {
      redirect_uri: this.redirectUri,
      scope: this.auth.oidcScopes,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    };
    if (options.loginHint && EMAIL_RE.test(options.loginHint)) {
      params.login_hint = options.loginHint;
    }
    if (options.provider === 'google' && this.auth.oidcGoogleIdentityProvider) {
      params.identity_provider = this.auth.oidcGoogleIdentityProvider;
    }

    let url = client.buildAuthorizationUrl(config, params);
    if (options.intent === 'signup' && this.auth.oidcSignupEndpoint && !params.identity_provider) {
      // Same OAuth parameters against the provider's sign-up page.
      const signup = new URL(this.auth.oidcSignupEndpoint);
      signup.search = url.search;
      url = signup;
    }
    return { url: url.toString(), state, nonce, codeVerifier };
  }

  /**
   * Exchanges the code using the exact registered redirect URI plus the
   * callback's own query string, so a spoofed Host/X-Forwarded-* cannot change
   * the redirect_uri sent to the token endpoint.
   */
  async exchange(
    rawQuery: string,
    expected: { state: string; nonce: string; codeVerifier: string },
  ): Promise<OidcIdentityProfile> {
    const config = await this.getConfiguration();
    const currentUrl = new URL(this.redirectUri);
    currentUrl.search = rawQuery;
    const tokens = await client.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: expected.codeVerifier,
      expectedState: expected.state,
      expectedNonce: expected.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error('ID token is missing');
    return profileFromClaims(claims as Record<string, unknown>);
  }

  /** Discovered issuer and JWKS location (for verifying ID tokens obtained outside the redirect flow). */
  async issuerMetadata(): Promise<{ issuer: string; jwksUri: string; clientId: string }> {
    const config = await this.getConfiguration();
    const metadata = config.serverMetadata();
    if (!metadata.jwks_uri) throw new ServiceUnavailableException('Issuer publishes no JWKS');
    return { issuer: metadata.issuer, jwksUri: metadata.jwks_uri, clientId: config.clientMetadata().client_id };
  }

  /** Optional provider logout URL (Cognito /logout) to end the IdP session too. */
  buildLogoutUrl(appOrigin: string): string | null {
    const endpoint = this.auth.oidcLogoutEndpoint;
    if (!endpoint || !this.auth.oidcClientId) return null;
    try {
      const url = new URL(endpoint);
      url.searchParams.set('client_id', this.auth.oidcClientId);
      url.searchParams.set('logout_uri', `${new URL(appOrigin).origin}/login?signedOut=1`);
      return url.toString();
    } catch (error) {
      this.logger.warn({ err: error }, 'Invalid OIDC_LOGOUT_ENDPOINT');
      return null;
    }
  }
}
