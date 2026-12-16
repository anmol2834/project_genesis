import { createHash, createHmac } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthConfig } from '../../../config/auth.config.js';
import { SrpSession, srpPoolName } from './cognito-srp.js';

const COGNITO_ISSUER_RE = /^https:\/\/cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([\w-]+_[A-Za-z0-9]+)\/?$/;
const REQUEST_TIMEOUT_MS = 10_000;
const ALIAS_POOL_RE = /cannot be of email format|configured for email alias/i;

/** A Cognito API error, e.g. NotAuthorizedException, or ServiceUnavailable for transport failures. */
export class CognitoApiError extends Error {
  constructor(
    readonly type: string,
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'CognitoApiError';
  }
}

export interface CognitoAuthResult {
  IdToken?: string;
  AccessToken?: string;
  RefreshToken?: string;
  ExpiresIn?: number;
}

export interface CognitoAuthResponse {
  AuthenticationResult?: CognitoAuthResult;
  ChallengeName?: string;
  ChallengeParameters?: Record<string, string>;
  Session?: string;
}

export interface CognitoCodeDelivery {
  Destination?: string;
  DeliveryMedium?: string;
}

export interface CognitoMfaStatus {
  PreferredMfaSetting?: string;
  UserMFASettingList?: string[];
}

/**
 * Minimal client for the Cognito user-pool operations that are designed to be
 * called with only the app client ID (+ SECRET_HASH): no AWS credentials are
 * needed or held. Passwords are forwarded to Cognito over TLS and never stored
 * or logged by ProxiPilot.
 */
@Injectable()
export class CognitoPasswordService {
  private readonly logger = new Logger(CognitoPasswordService.name);

  /** Learned from Cognito when COGNITO_USERNAME_MODE is not set. */
  private detectedAliasPool = false;

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

  private get aliasPool(): boolean {
    return this.auth.cognitoUsernameMode === 'alias' || (this.auth.cognitoUsernameMode !== 'email' && this.detectedAliasPool);
  }

  /**
   * Pools where email is an alias reject email-shaped usernames, so ProxiPilot
   * signs users up with a stable username derived from the (lower-cased) email.
   * Unconfirmed users can only be addressed by that username; once verified,
   * the email works as the sign-in alias.
   */
  static generatedUsername(email: string): string {
    return `pp-${createHash('sha256').update(`proxipilot-signup:${email.toLowerCase()}`).digest('hex').slice(0, 40)}`;
  }

  /** Runs an operation addressed by username, switching to alias mode if Cognito says the pool needs it. */
  private async byUsername<T>(
    email: string,
    run: (username: string) => Promise<T>,
    options: { fallbackOnNotFound?: boolean } = {},
  ): Promise<T> {
    if (this.aliasPool) {
      const generated = CognitoPasswordService.generatedUsername(email);
      try {
        return await run(generated);
      } catch (error) {
        if (
          options.fallbackOnNotFound &&
          error instanceof CognitoApiError &&
          error.type === 'UserNotFoundException'
        ) {
          try {
            return await run(email);
          } catch (fallbackError) {
            if (
              fallbackError instanceof CognitoApiError &&
              fallbackError.type === 'InvalidParameterException' &&
              ALIAS_POOL_RE.test(fallbackError.message)
            ) {
              throw error;
            }
            throw fallbackError;
          }
        }
        throw error;
      }
    }

    try {
      return await run(email);
    } catch (error) {
      const aliasRejected =
        error instanceof CognitoApiError &&
        error.type === 'InvalidParameterException' &&
        ALIAS_POOL_RE.test(error.message);
      const retryGenerated =
        this.auth.cognitoUsernameMode === undefined &&
        (aliasRejected ||
          (Boolean(options.fallbackOnNotFound) &&
            error instanceof CognitoApiError &&
            error.type === 'UserNotFoundException'));

      if (retryGenerated) {
        if (aliasRejected) {
          this.detectedAliasPool = true;
          this.logger.warn('Cognito pool uses email as an alias; set COGNITO_USERNAME_MODE=alias to skip detection');
        }
        try {
          const result = await run(CognitoPasswordService.generatedUsername(email));
          this.detectedAliasPool = true;
          return result;
        } catch (retryError) {
          if (retryError instanceof CognitoApiError && retryError.type !== 'UserNotFoundException') {
            this.detectedAliasPool = true;
          }
          throw retryError;
        }
      }
      throw error;
    }
  }

  private get auth(): AuthConfig {
    return this.configService.getOrThrow<AuthConfig>('auth');
  }

  get isEnabled(): boolean {
    return this.auth.oidcEnabled && this.auth.passwordAuthEnabled && Boolean(this.auth.oidcClientId);
  }

  get minPasswordLength(): number {
    return this.auth.passwordMinLength;
  }

  private get endpoint(): string {
    if (this.auth.cognitoApiEndpoint) return this.auth.cognitoApiEndpoint;
    const match = COGNITO_ISSUER_RE.exec(this.auth.oidcIssuerUrl ?? '');
    if (!match) {
      throw new CognitoApiError('ServiceUnavailable', 'Cognito issuer is not configured', 503);
    }
    return `https://cognito-idp.${match[1]}.amazonaws.com/`;
  }

  private get clientId(): string {
    const id = this.auth.oidcClientId;
    if (!id) throw new CognitoApiError('ServiceUnavailable', 'Cognito app client is not configured', 503);
    return id;
  }

  /** Required by app clients that have a secret: Base64(HMAC_SHA256(secret, username + clientId)). */
  private secretHash(username: string): Record<string, string> {
    const secret = this.auth.oidcClientSecret;
    if (!secret || secret.startsWith('REPLACE_ME')) return {};
    return {
      SecretHash: createHmac('sha256', secret).update(username + this.clientId).digest('base64'),
    };
  }

  private async call<T>(operation: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-amz-json-1.1',
          'x-amz-target': `AWSCognitoIdentityProviderService.${operation}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(
        { operation, err: error instanceof Error ? error.name : 'unknown' },
        'Cognito request failed',
      );
      throw new CognitoApiError('ServiceUnavailable', 'Identity provider is unreachable', 503);
    }

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }
    if (response.ok) return parsed as T;

    const rawType =
      (typeof parsed.__type === 'string' && parsed.__type) ||
      response.headers.get('x-amzn-errortype') ||
      'UnknownError';
    const type = rawType.split('#').pop()!.split(':')[0];
    const message =
      (typeof parsed.message === 'string' && parsed.message) ||
      (typeof parsed.Message === 'string' && parsed.Message) ||
      'Identity provider rejected the request';
    // Only the error type is logged: messages can echo user input.
    this.logger.log({ operation, type, status: response.status }, 'Cognito returned an error');
    throw new CognitoApiError(type, message, response.status >= 500 ? 503 : response.status);
  }

  /**
   * `name` is optional: the sign-up form only asks for email and password. A
   * pool that marks `name` as required gets the email's local part as a
   * placeholder (the user's real name is collected during workspace setup).
   */
  async signUp(email: string, password: string, name?: string) {
    const attempt = (displayName: string | undefined) =>
      this.byUsername(email, (username) =>
        this.call<{ UserConfirmed?: boolean; UserSub?: string; CodeDeliveryDetails?: CognitoCodeDelivery }>('SignUp', {
          ClientId: this.clientId,
          ...this.secretHash(username),
          Username: username,
          Password: password,
          UserAttributes: [
            { Name: 'email', Value: email },
            ...(displayName ? [{ Name: 'name', Value: displayName }] : []),
          ],
        }),
      );
    try {
      return await attempt(name);
    } catch (error) {
      if (
        !name &&
        error instanceof CognitoApiError &&
        error.type === 'InvalidParameterException' &&
        /\bname\b/i.test(error.message) &&
        /required|missing/i.test(error.message)
      ) {
        return attempt(email.split('@')[0]?.slice(0, 120) || email);
      }
      throw error;
    }
  }

  confirmSignUp(email: string, code: string) {
    return this.byUsername(
      email,
      (username) =>
        this.call<Record<string, never>>('ConfirmSignUp', {
          ClientId: this.clientId,
          ...this.secretHash(username),
          Username: username,
          ConfirmationCode: code,
        }),
      { fallbackOnNotFound: true },
    );
  }

  async resendConfirmationCode(email: string, preferredUsername?: string) {
    const sendForUsername = (username: string) =>
      this.call<{ CodeDeliveryDetails?: CognitoCodeDelivery }>('ResendConfirmationCode', {
        ClientId: this.clientId,
        ...this.secretHash(username),
        Username: username,
      });

    if (preferredUsername) {
      try {
        return await sendForUsername(preferredUsername);
      } catch (error) {
        if (!(error instanceof CognitoApiError && error.type === 'UserNotFoundException')) {
          throw error;
        }
      }
    }

    return this.byUsername(email, sendForUsername, { fallbackOnNotFound: true });
  }

  initiatePasswordAuth(email: string, password: string) {
    // A verified email is a valid USERNAME in both pool modes.
    return this.initiate(email, password);
  }

  /** Alias pools only: an unconfirmed account can't be found by email, only by its generated username. */
  async initiateUnconfirmedPasswordAuth(email: string, password: string) {
    if (this.auth.cognitoUsernameMode === 'email') return null;
    try {
      return await this.initiate(CognitoPasswordService.generatedUsername(email), password);
    } catch (error) {
      if (
        this.auth.cognitoUsernameMode === undefined &&
        error instanceof CognitoApiError &&
        error.type === 'UserNotConfirmedException'
      ) {
        this.detectedAliasPool = true;
      }
      throw error;
    }
  }

  private async initiate(username: string, password: string): Promise<CognitoAuthResponse> {
    if (this.auth.cognitoPasswordFlow === 'srp') return this.initiateSrp(username, password);
    const hash = this.secretHash(username);
    return this.call<CognitoAuthResponse>('InitiateAuth', {
      ClientId: this.clientId,
      AuthFlow: 'USER_PASSWORD_AUTH',
      AuthParameters: {
        USERNAME: username,
        PASSWORD: password,
        ...(hash.SecretHash ? { SECRET_HASH: hash.SecretHash } : {}),
      },
    });
  }

  /**
   * USER_SRP_AUTH: Cognito sends a PASSWORD_VERIFIER challenge and we answer
   * with an SRP proof, so the password itself never reaches Cognito. The
   * result is the same as USER_PASSWORD_AUTH: tokens, or an MFA challenge.
   */
  private async initiateSrp(username: string, password: string): Promise<CognitoAuthResponse> {
    const srp = new SrpSession(srpPoolName(this.auth.oidcIssuerUrl));
    const hash = this.secretHash(username);
    const first = await this.call<CognitoAuthResponse>('InitiateAuth', {
      ClientId: this.clientId,
      AuthFlow: 'USER_SRP_AUTH',
      AuthParameters: {
        USERNAME: username,
        SRP_A: srp.srpA,
        ...(hash.SecretHash ? { SECRET_HASH: hash.SecretHash } : {}),
      },
    });
    if (first.ChallengeName !== 'PASSWORD_VERIFIER') return first;

    const params = first.ChallengeParameters ?? {};
    const userId = params.USER_ID_FOR_SRP;
    if (!userId || !params.SALT || !params.SRP_B || !params.SECRET_BLOCK) {
      throw new CognitoApiError('ServiceUnavailable', 'Incomplete SRP challenge from the identity provider', 503);
    }
    let claim: Record<string, string>;
    try {
      claim = srp.passwordVerifier({
        userId,
        password,
        saltHex: params.SALT,
        srpBHex: params.SRP_B,
        secretBlock: params.SECRET_BLOCK,
      });
    } catch {
      throw new CognitoApiError('ServiceUnavailable', 'Invalid SRP challenge from the identity provider', 503);
    }
    return this.respondToChallenge('PASSWORD_VERIFIER', first.Session, userId, claim);
  }

  respondToChallenge(
    challengeName: string,
    session: string | undefined,
    username: string,
    responses: Record<string, string>,
  ) {
    const hash = this.secretHash(username);
    return this.call<CognitoAuthResponse>('RespondToAuthChallenge', {
      ClientId: this.clientId,
      ChallengeName: challengeName,
      ...(session ? { Session: session } : {}),
      ChallengeResponses: {
        USERNAME: username,
        ...responses,
        ...(hash.SecretHash ? { SECRET_HASH: hash.SecretHash } : {}),
      },
    });
  }

  forgotPassword(email: string) {
    return this.call<{ CodeDeliveryDetails?: CognitoCodeDelivery }>('ForgotPassword', {
      ClientId: this.clientId,
      ...this.secretHash(email),
      Username: email,
    });
  }

  confirmForgotPassword(email: string, code: string, password: string) {
    return this.call<Record<string, never>>('ConfirmForgotPassword', {
      ClientId: this.clientId,
      ...this.secretHash(email),
      Username: email,
      ConfirmationCode: code,
      Password: password,
    });
  }

  getUserMfaStatus(accessToken: string) {
    return this.call<CognitoMfaStatus>('GetUser', {
      AccessToken: accessToken,
    });
  }

  associateSoftwareToken(accessToken: string) {
    return this.call<{ SecretCode?: string }>('AssociateSoftwareToken', {
      AccessToken: accessToken,
    });
  }

  verifySoftwareToken(
    accessToken: string,
    userCode: string,
    friendlyDeviceName = 'ProxiPilot Authenticator',
  ) {
    return this.call<{ Status?: string }>('VerifySoftwareToken', {
      AccessToken: accessToken,
      UserCode: userCode,
      FriendlyDeviceName: friendlyDeviceName,
    });
  }

  setUserMfaPreference(
    accessToken: string,
    opts: {
      softwareToken?: { Enabled: boolean; PreferredMfa: boolean };
      sms?: { Enabled: boolean; PreferredMfa: boolean };
      email?: { Enabled: boolean; PreferredMfa: boolean };
    },
  ) {
    return this.call<Record<string, never>>('SetUserMFAPreference', {
      AccessToken: accessToken,
      ...(opts.softwareToken ? { SoftwareTokenMfaSettings: opts.softwareToken } : {}),
      ...(opts.sms ? { SMSMfaSettings: opts.sms } : {}),
      ...(opts.email ? { EmailMfaSettings: opts.email } : {}),
    });
  }

  /**
   * ProxiPilot keeps its own server-side session and never uses Cognito's
   * refresh token, so it is revoked immediately (best effort).
   */
  async revokeRefreshToken(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const secret = this.auth.oidcClientSecret;
    try {
      await this.call('RevokeToken', {
        ClientId: this.clientId,
        Token: refreshToken,
        ...(secret && !secret.startsWith('REPLACE_ME') ? { ClientSecret: secret } : {}),
      });
    } catch (error) {
      this.logger.warn(
        { type: error instanceof CognitoApiError ? error.type : 'unknown' },
        'Refresh token revocation failed',
      );
    }
  }
}
