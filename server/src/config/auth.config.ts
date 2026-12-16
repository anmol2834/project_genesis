import { registerAs } from '@nestjs/config';

const num = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const authConfig = registerAs('auth', () => {
  const production = (process.env.NODE_ENV ?? 'development') === 'production';
  const cookiePrefix = production ? '__Host-' : '';
  return {
    oidcEnabled: (process.env.OIDC_ENABLED ?? 'false') === 'true',
    oidcIssuerUrl: process.env.OIDC_ISSUER_URL,
    oidcClientId: process.env.OIDC_CLIENT_ID,
    oidcClientSecret: process.env.OIDC_CLIENT_SECRET,
    /** Exact callback registered with the provider; also used for the code exchange. */
    oidcRedirectUri: process.env.OIDC_REDIRECT_URI,
    oidcScopes: process.env.OIDC_SCOPES ?? 'openid email profile',
    /** Optional provider sign-up page (Cognito managed login: <domain>/signup). */
    oidcSignupEndpoint: process.env.OIDC_SIGNUP_ENDPOINT || undefined,
    /** Cognito `identity_provider` value for Google federation, e.g. "Google". */
    oidcGoogleIdentityProvider:
      process.env.OIDC_GOOGLE_IDENTITY_PROVIDER || undefined,
    passwordResetUrl: process.env.OIDC_PASSWORD_RESET_URL || undefined,
    /** Cognito /logout endpoint; when set, sign-out also ends the provider session. */
    oidcLogoutEndpoint: process.env.OIDC_LOGOUT_ENDPOINT || undefined,
    /**
     * Email + password sign-in/sign-up on ProxiPilot's own pages, proxied to the
     * Cognito user-pool API. Cognito stores the passwords; ProxiPilot never does.
     */
    passwordAuthEnabled: (process.env.COGNITO_PASSWORD_AUTH_ENABLED ?? 'false') === 'true',
    /** Override of the Cognito API endpoint (tests only); defaults from the issuer region. */
    cognitoApiEndpoint: process.env.COGNITO_API_ENDPOINT || undefined,
    passwordMinLength: num(process.env.PASSWORD_MIN_LENGTH, 8),
    cognitoPasswordFlow: (process.env.COGNITO_PASSWORD_FLOW === 'password' ? 'password' : 'srp') as 'srp' | 'password',
    cognitoUsernameMode: (process.env.COGNITO_USERNAME_MODE === 'alias'
      ? 'alias'
      : process.env.COGNITO_USERNAME_MODE === 'email'
        ? 'email'
        : undefined) as 'email' | 'alias' | undefined,
    challengeCookieName: `${cookiePrefix}proxipilot_challenge`,
    mfaCookieName: `${cookiePrefix}proxipilot_mfa`,
    inviteProofCookieName: `${cookiePrefix}proxipilot_invite_proof`,
    sessionSecret: process.env.SESSION_SECRET,
    sessionCookieName: `${cookiePrefix}${process.env.SESSION_COOKIE_NAME ?? 'proxipilot_session'}`,
    loginCookieName: `${cookiePrefix}proxipilot_login`,
    secureCookies: production || process.env.SESSION_COOKIE_SECURE === 'true',
    sessionIdleTtlSeconds: num(process.env.SESSION_IDLE_TTL_SECONDS, 2 * 3600),
    sessionAbsoluteTtlSeconds: num(process.env.SESSION_ABSOLUTE_TTL_SECONDS, 12 * 3600),
    sessionRememberIdleTtlSeconds: num(
      process.env.SESSION_REMEMBER_IDLE_TTL_SECONDS,
      7 * 24 * 3600,
    ),
    sessionRememberAbsoluteTtlSeconds: num(
      process.env.SESSION_REMEMBER_ABSOLUTE_TTL_SECONDS,
      30 * 24 * 3600,
    ),
    loginTransactionTtlSeconds: num(process.env.LOGIN_TRANSACTION_TTL_SECONDS, 600),
    invitationTtlHours: num(process.env.INVITATION_TTL_HOURS, 168),
  };
});

export type AuthConfig = ReturnType<typeof authConfig>;
