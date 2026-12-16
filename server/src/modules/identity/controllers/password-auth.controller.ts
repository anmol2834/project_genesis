import { Body, Controller, HttpCode, HttpStatus, Inject, Logger, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Authenticated, Public } from '../../../common/decorators/auth-policy.decorator.js';
import { apiError, ApiError } from '../../../common/utils/api-error.js';
import { openJson, sealJson } from '../../../common/utils/crypto.util.js';
import { safeReturnPath } from '../../../common/utils/safe-return-path.js';
import { authThrottle } from '../../../common/utils/throttle.util.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import {
  CognitoApiError,
  CognitoPasswordService,
  type CognitoAuthResponse,
} from '../services/cognito-password.service.js';
import { IdTokenInvalidError, IdTokenVerifier } from '../services/id-token-verifier.service.js';
import { SignInService } from '../services/sign-in.service.js';

const CHALLENGE_PURPOSE = 'cognito-auth-challenge';
const CHALLENGE_TTL_SECONDS = 300;
const MFA_PURPOSE = 'cognito-mfa-manage';
const MFA_TTL_SECONDS = 300;

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address');
// Never trimmed or transformed: the provider owns password rules.
const password = z.string().min(1).max(256);
const code = z.string().trim().regex(/^[A-Za-z0-9]{4,12}$/, 'Enter the code from your email');
const returnTo = z.string().max(2048).optional();

// Sign-up asks only for email + password; the name is collected with the
// workspace details. `name` stays accepted for older clients.
const signupSchema = z.object({ email, password, name: z.string().trim().min(1).max(120).optional() });
const confirmSchema = z.object({ email, code });
const emailOnlySchema = z.object({ email });
const loginSchema = z.object({
  email,
  password,
  remember: z.boolean().optional().default(false),
  returnTo,
  revokeOtherSessions: z.boolean().optional().default(false),
});
const challengeSchema = z
  .object({ code: code.optional(), newPassword: password.optional() })
  .refine((v) => Boolean(v.code) !== Boolean(v.newPassword), { message: 'Provide a code or a new password' });
const resetSchema = z.object({ email, code, password });
const mfaStartSchema = z.object({
  password,
  intent: z.enum(['check', 'enable', 'disable']),
});
const mfaConfirmSchema = z.object({ code });

class UnconfirmedLoginError extends Error {
  constructor(readonly username: string) {
    super('User is not confirmed.');
    this.name = 'UnconfirmedLoginError';
  }
}

type ChallengeKind = 'totp' | 'sms' | 'email' | 'new_password';

const CHALLENGES: Record<string, { kind: ChallengeKind; responseKey: string }> = {
  SOFTWARE_TOKEN_MFA: { kind: 'totp', responseKey: 'SOFTWARE_TOKEN_MFA_CODE' },
  SMS_MFA: { kind: 'sms', responseKey: 'SMS_MFA_CODE' },
  EMAIL_OTP: { kind: 'email', responseKey: 'EMAIL_OTP_CODE' },
  NEW_PASSWORD_REQUIRED: { kind: 'new_password', responseKey: 'NEW_PASSWORD' },
};

interface PendingChallenge {
  username: string;
  challengeName: string;
  session: string;
  remember: boolean;
  returnTo: string;
  revokeOtherSessions: boolean;
  expiresAt: number;
}

type PendingMfaAction =
  | {
      userId: string;
      mode: 'totp_verify';
      accessToken: string;
      expiresAt: number;
    }
  | {
      userId: string;
      mode: 'challenge_disable';
      username: string;
      challengeName: string;
      session: string;
      expiresAt: number;
    };

/**
 * Email + password sign-up, sign-in, verification, MFA and reset on
 * ProxiPilot's own pages. Every operation is delegated to the Cognito user
 * pool, which stores the passwords, sends codes and enforces lockout. A
 * successful sign-in ends exactly like the redirect flow: a verified ID token
 * becomes a server-side ProxiPilot session; Cognito tokens are discarded.
 *
 * Responses never reveal whether an email is registered.
 */
@ApiTags('auth')
@Controller({ path: 'auth/password', version: '1' })
export class PasswordAuthController {
  private readonly logger = new Logger(PasswordAuthController.name);

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(CognitoPasswordService) private readonly cognito: CognitoPasswordService,
    @Inject(IdTokenVerifier) private readonly idTokens: IdTokenVerifier,
    @Inject(SignInService) private readonly signIn: SignInService,
  ) {}

  private get auth(): AuthConfig {
    return this.configService.getOrThrow<AuthConfig>('auth');
  }

  private get appOrigin(): string {
    return new URL(this.configService.get<string>('app.appOrigin', 'http://localhost:3000')).origin;
  }

  /**
   * Login CSRF defence: these endpoints can create a session without one
   * existing, so the browser's Origin must be ours even when no cookie is sent.
   */
  private assertUsable(request: FastifyRequest): void {
    if (!this.cognito.isEnabled) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Password sign-in is not available');
    }
    const trusted = new Set([this.appOrigin]);
    const apiPublic = this.configService.get<string>('app.apiPublicOrigin');
    if (apiPublic) trusted.add(new URL(apiPublic).origin);
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !trusted.has(origin)) {
      throw apiError(HttpStatus.FORBIDDEN, 'csrf_origin', 'Request origin is not allowed');
    }
  }

  private toApiError(error: unknown, context: 'signup' | 'confirm' | 'login' | 'challenge' | 'reset' | 'mfa'): ApiError {
    if (error instanceof ApiError) return error;
    if (error instanceof UnconfirmedLoginError) {
      return apiError(HttpStatus.FORBIDDEN, 'confirmation_required', 'Verify your email to finish signing up.');
    }
    if (error instanceof IdTokenInvalidError) {
      this.logger.warn({ reason: error.message }, 'Provider ID token rejected');
      return apiError(HttpStatus.BAD_GATEWAY, 'auth_failed', 'Sign-in could not be verified. Please try again.');
    }
    if (!(error instanceof CognitoApiError)) {
      // Name plus driver error code/table only: messages can echo user input.
      const wrapped = error as { code?: unknown; table?: unknown; cause?: { code?: unknown; table?: unknown } };
      // Drizzle wraps driver errors; the Postgres code lives on the cause.
      const detail = typeof wrapped.code === 'string' ? wrapped : (wrapped.cause ?? {});
      this.logger.error(
        {
          context,
          err: error instanceof Error ? error.name : 'unknown',
          ...(typeof detail.code === 'string' ? { code: detail.code } : {}),
          ...(typeof detail.table === 'string' ? { table: detail.table } : {}),
          ...(detail.code === '42P01' || detail.code === '42703'
            ? { hint: 'Database schema is behind the code: run npm run db:migrate' }
            : {}),
        },
        'Password auth failure',
      );
      return apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Sign-in is temporarily unavailable');
    }
    if (/USER_PASSWORD_AUTH|USER_SRP_AUTH|flow not enabled|secret hash|client secret/i.test(error.message)) {
      // App-client misconfiguration, not a user mistake: fail closed and tell the operator.
      this.logger.error(
        { type: error.type },
        'Cognito app client misconfigured: enable the auth flow for COGNITO_PASSWORD_FLOW (ALLOW_USER_SRP_AUTH or ALLOW_USER_PASSWORD_AUTH) and check OIDC_CLIENT_SECRET',
      );
      return apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Password sign-in is not available');
    }
    switch (error.type) {
      case 'InvalidPasswordException':
        return apiError(HttpStatus.BAD_REQUEST, 'password_policy', error.message.replace(/^Password does not conform to policy: /, ''));
      case 'CodeMismatchException':
      case 'EnableSoftwareTokenMFAException':
        return apiError(HttpStatus.BAD_REQUEST, 'code_invalid', 'That code is incorrect. Check the latest code and try again.');
      case 'ExpiredCodeException':
        return apiError(HttpStatus.BAD_REQUEST, 'code_expired', 'That code has expired. Request a new one.');
      case 'UserNotConfirmedException':
        return apiError(HttpStatus.FORBIDDEN, 'confirmation_required', 'Verify your email to finish signing up.');
      case 'PasswordResetRequiredException':
        return apiError(HttpStatus.FORBIDDEN, 'password_reset_required', 'Reset your password to continue.');
      case 'TooManyRequestsException':
      case 'LimitExceededException':
      case 'TooManyFailedAttemptsException':
        return apiError(HttpStatus.TOO_MANY_REQUESTS, 'rate_limited', 'Too many attempts. Wait a few minutes and try again.');
      case 'CodeDeliveryFailureException':
        return apiError(HttpStatus.BAD_GATEWAY, 'code_delivery_failed', 'We could not send the code. Try again shortly.');
      case 'NotAuthorizedException':
        if (/attempts exceeded/i.test(error.message)) {
          return apiError(HttpStatus.TOO_MANY_REQUESTS, 'rate_limited', 'Too many attempts. Wait a few minutes and try again.');
        }
        if (context === 'challenge') {
          return apiError(HttpStatus.UNAUTHORIZED, 'challenge_expired', 'This verification step expired. Sign in again.');
        }
        if (context === 'login') {
          return apiError(HttpStatus.UNAUTHORIZED, 'invalid_credentials', 'Incorrect email or password.');
        }
        if (/USER_PASSWORD_AUTH|not enabled|not supported/i.test(error.message)) {
          return apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Password sign-in is not enabled for this app client');
        }
        return apiError(HttpStatus.BAD_REQUEST, 'code_invalid', 'That code is incorrect or already used.');
      case 'AliasExistsException':
        // Only reachable with the emailed code, so the caller already owns this address.
        return apiError(HttpStatus.CONFLICT, 'account_exists', 'An account already uses this email. Sign in or reset your password.');
      case 'UserNotFoundException':
        return context === 'login'
          ? apiError(HttpStatus.UNAUTHORIZED, 'invalid_credentials', 'Incorrect email or password.')
          : apiError(HttpStatus.BAD_REQUEST, 'code_invalid', 'That code is incorrect or already used.');
      case 'InvalidParameterException':
        if (context === 'mfa') {
          return apiError(
            HttpStatus.BAD_REQUEST,
            'mfa_pool_unsupported',
            'Your Cognito identity pool does not have authenticator MFA enabled for per-user activation.',
          );
        }
        return apiError(HttpStatus.BAD_REQUEST, 'invalid_request', 'Check the details and try again.');
      case 'ServiceUnavailable':
      default:
        return apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Sign-in is temporarily unavailable');
    }
  }

  private challengeCookieOptions(maxAge?: number) {
    return {
      path: '/',
      httpOnly: true,
      secure: this.auth.secureCookies,
      sameSite: 'strict' as const,
      ...(maxAge ? { maxAge } : {}),
    };
  }

  private secret(): string {
    const secret = this.auth.sessionSecret;
    if (!secret || secret.length < 32) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'auth_unavailable', 'Session signing is not configured');
    }
    return secret;
  }

  /** Turns a Cognito auth response into a session, a pending challenge, or a hosted fallback. */
  private async settle(
    request: FastifyRequest,
    reply: FastifyReply,
    result: CognitoAuthResponse,
    pending: Omit<PendingChallenge, 'challengeName' | 'session' | 'expiresAt'>,
  ) {
    if (result.AuthenticationResult?.IdToken) {
      reply.clearCookie(this.auth.challengeCookieName, this.challengeCookieOptions());
      const profile = await this.idTokens.verify(result.AuthenticationResult.IdToken);
      await this.signIn.complete(request, reply, profile, {
        remember: pending.remember,
        revokeOtherSessions: pending.revokeOtherSessions,
      });
      void this.cognito.revokeRefreshToken(result.AuthenticationResult.RefreshToken);
      return { status: 'signed_in' as const, redirectTo: safeReturnPath(pending.returnTo, this.appOrigin) };
    }

    const known = result.ChallengeName ? CHALLENGES[result.ChallengeName] : undefined;
    if (!known || !result.Session) {
      // MFA enrolment and other provider-specific steps run on the hosted page.
      reply.clearCookie(this.auth.challengeCookieName, this.challengeCookieOptions());
      return { status: 'hosted_required' as const };
    }
    const sealed = sealJson(this.secret(), CHALLENGE_PURPOSE, {
      ...pending,
      // Challenge answers must name the pool's real username, not the email alias.
      username: result.ChallengeParameters?.USER_ID_FOR_SRP || result.ChallengeParameters?.USERNAME || pending.username,
      challengeName: result.ChallengeName!,
      session: result.Session,
      expiresAt: Date.now() + CHALLENGE_TTL_SECONDS * 1000,
    } satisfies PendingChallenge);
    reply.setCookie(this.auth.challengeCookieName, sealed, this.challengeCookieOptions(CHALLENGE_TTL_SECONDS));
    return {
      status: 'challenge' as const,
      challenge: known.kind,
      delivery: result.ChallengeParameters?.CODE_DELIVERY_DESTINATION ?? null,
    };
  }

  @Public()
  @Throttle(authThrottle())
  @Post('signup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create an email + password account (Cognito sends a verification code)' })
  async signup(@Req() request: FastifyRequest, @Body({ schema: signupSchema }) body: z.infer<typeof signupSchema>) {
    this.assertUsable(request);
    if (body.password.length < this.cognito.minPasswordLength) {
      throw apiError(HttpStatus.BAD_REQUEST, 'password_policy', `Use at least ${this.cognito.minPasswordLength} characters.`);
    }
    try {
      const result = await this.cognito.signUp(body.email, body.password, body.name);
      if (result.UserConfirmed) return { status: 'confirmed' as const };
      let delivery: string | null = result.CodeDeliveryDetails?.Destination ?? null;
      // Ensure Cognito dispatched a confirmation code even if SignUp omitted CodeDeliveryDetails.
      if (!delivery) {
        try {
          const resent = await this.cognito.resendConfirmationCode(body.email);
          delivery = resent.CodeDeliveryDetails?.Destination ?? null;
        } catch (resendError) {
          const mapped = this.toApiError(resendError, 'confirm');
          if ([429, 502, 503].includes(mapped.getStatus())) throw mapped;
          this.logger.warn(
            { type: resendError instanceof CognitoApiError ? resendError.type : 'unknown' },
            'Initial confirmation code dispatch failed after SignUp',
          );
        }
      }
      return { status: 'confirmation_required' as const, delivery };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof CognitoApiError && error.type === 'UsernameExistsException') {
        // If this account exists but is still unconfirmed, trigger Cognito's verification
        // code immediately so the user does not have to click Resend manually. Confirmed or
        // unknown accounts keep the exact same response (zero enumeration), while transient
        // rate-limit / delivery failures are surfaced honestly.
        try {
          await this.cognito.resendConfirmationCode(body.email);
        } catch (resendError) {
          const mapped = this.toApiError(resendError, 'confirm');
          if ([429, 502, 503].includes(mapped.getStatus())) throw mapped;
          /* already confirmed or nonexistent — fail silently to preserve non-enumeration */
        }
        return { status: 'confirmation_required' as const, delivery: null };
      }
      throw this.toApiError(error, 'signup');
    }
  }

  @Public()
  @Throttle(authThrottle())
  @Post('confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm the email verification code' })
  async confirm(@Req() request: FastifyRequest, @Body({ schema: confirmSchema }) body: z.infer<typeof confirmSchema>) {
    this.assertUsable(request);
    try {
      await this.cognito.confirmSignUp(body.email, body.code);
      return { status: 'confirmed' as const };
    } catch (error) {
      if (error instanceof CognitoApiError && error.type === 'NotAuthorizedException' && /CONFIRMED/i.test(error.message)) {
        return { status: 'confirmed' as const };
      }
      throw this.toApiError(error, 'confirm');
    }
  }

  @Public()
  @Throttle(authThrottle())
  @Post('resend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Resend the email verification code' })
  async resend(@Req() request: FastifyRequest, @Body({ schema: emailOnlySchema }) body: z.infer<typeof emailOnlySchema>) {
    this.assertUsable(request);
    try {
      await this.cognito.resendConfirmationCode(body.email);
    } catch (error) {
      const mapped = this.toApiError(error, 'confirm');
      if ([429, 502, 503].includes(mapped.getStatus())) throw mapped;
      // Unknown or already-confirmed accounts get the same answer.
    }
    return { status: 'code_sent' as const };
  }

  @Public()
  @Throttle(authThrottle())
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email + password' })
  async login(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body({ schema: loginSchema }) body: z.infer<typeof loginSchema>,
  ) {
    this.assertUsable(request);
    const pending = {
      username: body.email,
      remember: body.remember,
      returnTo: safeReturnPath(body.returnTo, this.appOrigin),
      revokeOtherSessions: body.revokeOtherSessions,
    };
    try {
      const result = await this.initiateLogin(body.email, body.password);
      return await this.settle(request, reply, result, pending);
    } catch (error) {
      if (error instanceof UnconfirmedLoginError) {
        try {
          await this.cognito.resendConfirmationCode(body.email, error.username);
          throw apiError(
            HttpStatus.FORBIDDEN,
            'confirmation_required',
            'Verify your email to finish signing up. We sent a fresh verification code to your email.',
          );
        } catch (resendError) {
          if (resendError instanceof ApiError) throw resendError;
          const mapped = this.toApiError(resendError, 'confirm');
          this.logger.warn(
            {
              type: resendError instanceof CognitoApiError ? resendError.type : 'unknown',
              code: mapped.code,
            },
            'Confirmation code resend failed during unconfirmed sign-in',
          );
          if (mapped.code === 'rate_limited') {
            throw apiError(
              HttpStatus.FORBIDDEN,
              'confirmation_required',
              'Verify your email to finish signing up. Cognito temporarily rate-limited sending another code — check your inbox for an earlier code or click Resend in a moment.',
            );
          }
          throw apiError(
            HttpStatus.FORBIDDEN,
            'confirmation_required',
            'Verify your email to finish signing up. We could not send a fresh code right now — check your inbox or click Resend shortly.',
          );
        }
      }
      if (error instanceof CognitoApiError && error.type === 'UserNotConfirmedException') {
        await this.cognito.resendConfirmationCode(body.email).catch(() => undefined);
      }
      throw this.toApiError(error, 'login');
    }
  }

  /**
   * In alias pools an unverified email is not yet a sign-in alias, so a failed
   * attempt is retried with the generated username; that is what surfaces
   * UserNotConfirmed (and a fresh code) for people who never finished verifying.
   */
  private async initiateLogin(email: string, password: string): Promise<CognitoAuthResponse> {
    try {
      return await this.cognito.initiatePasswordAuth(email, password);
    } catch (error) {
      if (error instanceof CognitoApiError && error.type === 'UserNotConfirmedException') {
        throw new UnconfirmedLoginError(email);
      }
      const notFound =
        error instanceof CognitoApiError &&
        (error.type === 'UserNotFoundException' ||
          (error.type === 'NotAuthorizedException' && /incorrect username or password/i.test(error.message)));
      if (!notFound) throw error;
      try {
        const retryResult = await this.cognito.initiateUnconfirmedPasswordAuth(email, password);
        if (retryResult) return retryResult;
      } catch (retryError) {
        if (retryError instanceof CognitoApiError) {
          if (retryError.type === 'UserNotConfirmedException') {
            throw new UnconfirmedLoginError(CognitoPasswordService.generatedUsername(email));
          }
          if (
            retryError.type === 'PasswordResetRequiredException' ||
            retryError.type === 'TooManyFailedAttemptsException' ||
            retryError.type === 'LimitExceededException' ||
            retryError.type === 'TooManyRequestsException' ||
            (retryError.type === 'NotAuthorizedException' && /attempts exceeded/i.test(retryError.message))
          ) {
            throw retryError;
          }
        }
        throw error;
      }
      throw error;
    }
  }

  @Public()
  @Throttle(authThrottle())
  @Post('challenge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Answer an MFA code or new-password challenge' })
  async challenge(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body({ schema: challengeSchema }) body: z.infer<typeof challengeSchema>,
  ) {
    this.assertUsable(request);
    const raw = request.cookies?.[this.auth.challengeCookieName];
    let pending: PendingChallenge | null = null;
    if (typeof raw === 'string' && raw.length < 4096) {
      try {
        pending = openJson<PendingChallenge>(this.secret(), CHALLENGE_PURPOSE, raw);
      } catch {
        pending = null;
      }
    }
    if (!pending || pending.expiresAt < Date.now()) {
      reply.clearCookie(this.auth.challengeCookieName, this.challengeCookieOptions());
      throw apiError(HttpStatus.UNAUTHORIZED, 'challenge_expired', 'This verification step expired. Sign in again.');
    }
    const known = CHALLENGES[pending.challengeName];
    const answer = known?.kind === 'new_password' ? body.newPassword : body.code;
    if (!known || !answer) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_request', 'This step needs a different answer.');
    }
    try {
      const result = await this.cognito.respondToChallenge(pending.challengeName, pending.session, pending.username, {
        [known.responseKey]: answer,
      });
      return await this.settle(request, reply, result, pending);
    } catch (error) {
      const mapped = this.toApiError(error, 'challenge');
      if (mapped.code === 'challenge_expired') {
        reply.clearCookie(this.auth.challengeCookieName, this.challengeCookieOptions());
      }
      throw mapped;
    }
  }

  @Public()
  @Throttle(authThrottle())
  @Post('forgot')
  @HttpCode(200)
  @ApiOperation({ summary: 'Email a password reset code' })
  async forgot(@Req() request: FastifyRequest, @Body({ schema: emailOnlySchema }) body: z.infer<typeof emailOnlySchema>) {
    this.assertUsable(request);
    try {
      await this.cognito.forgotPassword(body.email);
    } catch (error) {
      const mapped = this.toApiError(error, 'reset');
      if ([429, 503].includes(mapped.getStatus()) || mapped.code === 'code_delivery_failed') throw mapped;
      // Unknown accounts get the same answer as known ones.
    }
    return { status: 'code_sent' as const };
  }

  @Public()
  @Throttle(authThrottle())
  @Post('reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password with the emailed code' })
  async reset(@Req() request: FastifyRequest, @Body({ schema: resetSchema }) body: z.infer<typeof resetSchema>) {
    this.assertUsable(request);
    if (body.password.length < this.cognito.minPasswordLength) {
      throw apiError(HttpStatus.BAD_REQUEST, 'password_policy', `Use at least ${this.cognito.minPasswordLength} characters.`);
    }
    try {
      await this.cognito.confirmForgotPassword(body.email, body.code, body.password);
      return { status: 'password_reset' as const };
    } catch (error) {
      throw this.toApiError(error, 'reset');
    }
  }

  private async disableMfaMethods(accessToken: string, methods: readonly string[]): Promise<void> {
    const hasTotp = methods.includes('SOFTWARE_TOKEN_MFA');
    const hasSms = methods.includes('SMS_MFA');
    const hasEmail = methods.includes('EMAIL_OTP');
    if (!hasTotp && !hasSms && !hasEmail) return;
    await this.cognito.setUserMfaPreference(accessToken, {
      ...(hasTotp ? { softwareToken: { Enabled: false, PreferredMfa: false } } : {}),
      ...(hasSms ? { sms: { Enabled: false, PreferredMfa: false } } : {}),
      ...(hasEmail ? { email: { Enabled: false, PreferredMfa: false } } : {}),
    });
  }

  @Authenticated()
  @Throttle(authThrottle())
  @Post('mfa/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify current password to inspect, turn on, or turn off 2FA in Cognito' })
  async mfaStart(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body({ schema: mfaStartSchema }) body: z.infer<typeof mfaStartSchema>,
  ) {
    this.assertUsable(request);
    const authUser = request.authUser;
    if (!authUser?.email) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'mfa_unavailable',
        'Two-factor controls require an email & password account.',
      );
    }

    try {
      const result = await this.initiateLogin(authUser.email, body.password);
      if (result.ChallengeName) {
        const known = CHALLENGES[result.ChallengeName];
        if (!known || !result.Session) {
          return { status: 'hosted_required' as const, mfaEnabled: true };
        }
        if (body.intent === 'disable') {
          const sealed = sealJson(this.secret(), MFA_PURPOSE, {
            userId: authUser.userId,
            mode: 'challenge_disable',
            username:
              result.ChallengeParameters?.USER_ID_FOR_SRP ||
              result.ChallengeParameters?.USERNAME ||
              authUser.email,
            challengeName: result.ChallengeName,
            session: result.Session,
            expiresAt: Date.now() + MFA_TTL_SECONDS * 1000,
          } satisfies PendingMfaAction);
          reply.setCookie(this.auth.mfaCookieName, sealed, this.challengeCookieOptions(MFA_TTL_SECONDS));
          return {
            status: 'challenge_required' as const,
            mfaEnabled: true,
            method: known.kind,
            delivery: result.ChallengeParameters?.CODE_DELIVERY_DESTINATION ?? null,
          };
        }
        return {
          status: body.intent === 'enable' ? ('already_enabled' as const) : ('enabled' as const),
          mfaEnabled: true,
          methods: [known.kind],
          preferredMethod: known.kind,
        };
      }

      const accessToken = result.AuthenticationResult?.AccessToken;
      void this.cognito.revokeRefreshToken(result.AuthenticationResult?.RefreshToken);
      if (!accessToken) {
        throw apiError(HttpStatus.BAD_GATEWAY, 'auth_failed', 'Could not verify identity token');
      }

      const mfaInfo = await this.cognito.getUserMfaStatus(accessToken);
      const methods = mfaInfo.UserMFASettingList ?? [];
      const mfaEnabled = Boolean(mfaInfo.PreferredMfaSetting || methods.length > 0);

      if (body.intent === 'check') {
        reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
        return {
          status: mfaEnabled ? ('enabled' as const) : ('disabled' as const),
          mfaEnabled,
          methods,
          preferredMethod: mfaInfo.PreferredMfaSetting ?? null,
        };
      }

      if (body.intent === 'enable') {
        if (mfaEnabled) {
          reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
          return {
            status: 'already_enabled' as const,
            mfaEnabled: true,
            methods,
            preferredMethod: mfaInfo.PreferredMfaSetting ?? null,
          };
        }
        const assoc = await this.cognito.associateSoftwareToken(accessToken);
        if (!assoc.SecretCode) {
          throw apiError(HttpStatus.BAD_GATEWAY, 'mfa_setup_failed', 'Authenticator setup secret was not returned');
        }
        const sealed = sealJson(this.secret(), MFA_PURPOSE, {
          userId: authUser.userId,
          mode: 'totp_verify',
          accessToken,
          expiresAt: Date.now() + MFA_TTL_SECONDS * 1000,
        } satisfies PendingMfaAction);
        reply.setCookie(this.auth.mfaCookieName, sealed, this.challengeCookieOptions(MFA_TTL_SECONDS));
        return {
          status: 'totp_setup' as const,
          mfaEnabled: false,
          secretCode: assoc.SecretCode,
          otpauthUri: `otpauth://totp/${encodeURIComponent(`ProxiPilot:${authUser.email}`)}?secret=${encodeURIComponent(assoc.SecretCode)}&issuer=ProxiPilot`,
        };
      }

      // intent === 'disable'
      reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
      if (!mfaEnabled) {
        return { status: 'already_disabled' as const, mfaEnabled: false, methods: [] };
      }
      await this.disableMfaMethods(accessToken, methods);
      return { status: 'disabled' as const, mfaEnabled: false, methods: [] };
    } catch (error) {
      throw this.toApiError(error, 'mfa');
    }
  }

  @Authenticated()
  @Throttle(authThrottle())
  @Post('mfa/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Complete 2FA activation or turn-off verification using the 6-digit code' })
  async mfaConfirm(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body({ schema: mfaConfirmSchema }) body: z.infer<typeof mfaConfirmSchema>,
  ) {
    this.assertUsable(request);
    const authUser = request.authUser;
    const raw = request.cookies?.[this.auth.mfaCookieName];
    let pending: PendingMfaAction | null = null;
    if (typeof raw === 'string' && raw.length < 8192) {
      try {
        pending = openJson<PendingMfaAction>(this.secret(), MFA_PURPOSE, raw);
      } catch {
        pending = null;
      }
    }
    if (!pending || pending.expiresAt < Date.now() || !authUser || pending.userId !== authUser.userId) {
      reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        'challenge_expired',
        'This verification step expired. Please enter your password again.',
      );
    }

    try {
      if (pending.mode === 'totp_verify') {
        await this.cognito.verifySoftwareToken(pending.accessToken, body.code);
        await this.cognito.setUserMfaPreference(pending.accessToken, {
          softwareToken: { Enabled: true, PreferredMfa: true },
        });
        reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
        return {
          status: 'enabled' as const,
          mfaEnabled: true,
          methods: ['SOFTWARE_TOKEN_MFA'],
          preferredMethod: 'SOFTWARE_TOKEN_MFA',
        };
      }

      const known = CHALLENGES[pending.challengeName];
      if (!known) {
        reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
        throw apiError(HttpStatus.BAD_REQUEST, 'invalid_request', 'Unsupported verification method');
      }
      const res = await this.cognito.respondToChallenge(
        pending.challengeName,
        pending.session,
        pending.username,
        { [known.responseKey]: body.code },
      );
      const accessToken = res.AuthenticationResult?.AccessToken;
      void this.cognito.revokeRefreshToken(res.AuthenticationResult?.RefreshToken);
      if (!accessToken) {
        throw apiError(HttpStatus.BAD_GATEWAY, 'auth_failed', 'Could not complete verification');
      }
      const mfaInfo = await this.cognito.getUserMfaStatus(accessToken);
      await this.disableMfaMethods(accessToken, mfaInfo.UserMFASettingList ?? [pending.challengeName]);
      reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
      return {
        status: 'disabled' as const,
        mfaEnabled: false,
        methods: [],
        preferredMethod: null,
      };
    } catch (error) {
      const mapped = this.toApiError(error, 'mfa');
      if (mapped.code === 'challenge_expired') {
        reply.clearCookie(this.auth.mfaCookieName, this.challengeCookieOptions());
      }
      throw mapped;
    }
  }
}
