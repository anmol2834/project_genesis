import { Controller, Get, HttpCode, Inject, Logger, Post, Query, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../../../common/decorators/auth-policy.decorator.js';
import { safeReturnPath } from '../../../common/utils/safe-return-path.js';
import { authThrottle } from '../../../common/utils/throttle.util.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import { LoginTransactionService } from '../services/login-transaction.service.js';
import { OidcService } from '../services/oidc.service.js';
import { CognitoPasswordService } from '../services/cognito-password.service.js';
import { SessionService } from '../services/session.service.js';
import { SignInService } from '../services/sign-in.service.js';

type LoginErrorCode = 'login_expired' | 'provider_denied' | 'callback_failed' | 'auth_unavailable';


function firstString(value: unknown): string | undefined {
  if (Array.isArray(value)) return firstString(value[0]);
  return typeof value === 'string' ? value : undefined;
}

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(OidcService) private readonly oidc: OidcService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(LoginTransactionService) private readonly loginTransactions: LoginTransactionService,
    @Inject(SignInService) private readonly signIn: SignInService,
    @Inject(CognitoPasswordService) private readonly passwords: CognitoPasswordService,
  ) {}

  private get appOrigin(): string {
    return new URL(this.configService.get<string>('app.appOrigin', 'http://localhost:3000')).origin;
  }

  private loginErrorRedirect(code: LoginErrorCode, returnTo?: string): string {
    const url = new URL('/login', this.appOrigin);
    url.searchParams.set('error', code);
    if (returnTo && returnTo !== '/app') url.searchParams.set('returnTo', returnTo);
    return url.toString();
  }

  @Public()
  @Get('config')
  @ApiOperation({ summary: 'Public sign-in capabilities (no secrets)' })
  getConfig() {
    const auth = this.configService.getOrThrow<AuthConfig>('auth');
    return {
      oidcEnabled: this.oidc.isEnabled,
      googleEnabled: this.oidc.googleEnabled,
      signupEnabled: this.oidc.isEnabled,
      passwordEnabled: this.passwords.isEnabled,
      passwordMinLength: auth.passwordMinLength,
      passwordResetUrl: auth.passwordResetUrl ?? null,
      rememberMe: {
        idleSeconds: auth.sessionRememberIdleTtlSeconds,
        absoluteSeconds: auth.sessionRememberAbsoluteTtlSeconds,
      },
    };
  }

  @Public()
  @Throttle(authThrottle())
  @Get('login')
  @ApiOperation({ summary: 'Start the OIDC authorization code + PKCE flow' })
  async login(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    // Keeps the long-standing contract: disabled auth answers 503 (fail closed).
    if (!this.oidc.isEnabled) {
      await reply.status(503).send({
        statusCode: 503,
        error: 'Service Unavailable',
        code: 'auth_unavailable',
        message: 'OIDC authentication is disabled in this environment',
      });
      return;
    }

    const returnTo = safeReturnPath(firstString(query.returnTo), this.appOrigin);
    const intent = firstString(query.intent) === 'signup' ? 'signup' : 'login';
    const remember = ['1', 'true', 'on'].includes(firstString(query.remember) ?? '');
    const provider = firstString(query.provider) === 'google' ? 'google' : undefined;
    const loginHint = firstString(query.loginHint)?.trim().toLowerCase();

    try {
      const authz = await this.oidc.buildAuthorizationRequest({ intent, provider, loginHint });
      await this.loginTransactions.begin(reply, {
        state: authz.state,
        nonce: authz.nonce,
        codeVerifier: authz.codeVerifier,
        returnTo,
        intent,
        remember,
      });
      await reply.redirect(authz.url, 302);
    } catch (error) {
      this.logger.error({ err: error }, 'Unable to start OIDC login');
      await reply.redirect(this.loginErrorRedirect('auth_unavailable', returnTo), 302);
    }
  }

  @Public()
  @Throttle(authThrottle())
  @Get('callback')
  @ApiOperation({ summary: 'OIDC redirect target; establishes the server-side session' })
  async callback(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    const transaction = await this.loginTransactions.consume(request, reply);
    if (!transaction) {
      await reply.redirect(this.loginErrorRedirect('login_expired'), 302);
      return;
    }

    const providerError = firstString(query.error);
    if (providerError) {
      const code = providerError === 'access_denied' ? 'provider_denied' : 'callback_failed';
      await reply.redirect(this.loginErrorRedirect(code, transaction.returnTo), 302);
      return;
    }

    const rawUrl = request.url ?? '';
    const rawQuery = rawUrl.includes('?') ? rawUrl.slice(rawUrl.indexOf('?')) : '';

    try {
      const profile = await this.oidc.exchange(rawQuery, transaction);
      await this.signIn.complete(request, reply, profile, { remember: transaction.remember });
      await reply.redirect(
        new URL(safeReturnPath(transaction.returnTo, this.appOrigin), this.appOrigin).toString(),
        302,
      );
    } catch (error) {
      // Never log the query string: it holds the authorization code.
      this.logger.warn(
        { err: error instanceof Error ? { name: error.name, message: error.message } : 'unknown' },
        'OIDC callback rejected',
      );
      const unavailable =
        error instanceof Error && /fetch failed|ECONNREFUSED|ENOTFOUND|unavailable/i.test(error.message);
      await reply.redirect(
        this.loginErrorRedirect(unavailable ? 'auth_unavailable' : 'callback_failed', transaction.returnTo),
        302,
      );
    }
  }

  @Public()
  @Get('session')
  @ApiOperation({ summary: 'Current session state, profile and CSRF token' })
  getSession(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const auth = request.authUser;
    if (!auth) {
      if (this.sessions.hasSessionCookie(request)) {
        this.sessions.clearCookie(reply);
      }
      return { authenticated: false, oidcEnabled: this.oidc.isEnabled, user: null };
    }
    return {
      authenticated: true,
      oidcEnabled: this.oidc.isEnabled,
      user: {
        id: auth.userId,
        email: auth.email,
        emailVerified: auth.emailVerified,
        displayName: auth.displayName,
      },
      csrfToken: this.sessions.csrfTokenFor(auth.sessionId),
      session: {
        remember: auth.remember,
        idleExpiresAt: auth.idleExpiresAt.toISOString(),
        absoluteExpiresAt: auth.absoluteExpiresAt.toISOString(),
      },
    };
  }

  /** CSRF is enforced by the access guard whenever a session cookie is present. */
  @Public()
  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke the current session (durable logout)' })
  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const token = this.sessions.readToken(request);
    if (request.authUser) {
      await this.sessions.revoke(request.authUser.sessionId, 'logout');
    } else if (token) {
      await this.sessions.revokeByToken(token, 'logout');
    }
    this.sessions.clearCookie(reply);
    return { signedOut: true, providerLogoutUrl: this.oidc.buildLogoutUrl(this.appOrigin) };
  }
}
