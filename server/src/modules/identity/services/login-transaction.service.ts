import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { openJson, randomToken, sealJson, sha256 } from '../../../common/utils/crypto.util.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { loginTransactions } from '../../../infrastructure/database/schema/core.schema.js';

const HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PURPOSE = 'oidc-login-transaction';

export interface LoginTransactionPayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  intent: 'login' | 'signup';
  remember: boolean;
}

/**
 * OIDC authorization transactions: the browser only holds a random handle;
 * the PKCE verifier, state and nonce are stored encrypted and can be consumed
 * exactly once before they expire.
 */
@Injectable()
export class LoginTransactionService {
  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  private get auth(): AuthConfig {
    return this.configService.getOrThrow<AuthConfig>('auth');
  }

  private get secret(): string {
    const secret = this.auth.sessionSecret;
    if (!secret || secret.length < 32) {
      throw new ServiceUnavailableException('Session signing is not configured');
    }
    return secret;
  }

  async begin(reply: FastifyReply, payload: LoginTransactionPayload): Promise<void> {
    const handle = randomToken(32);
    const ttl = this.auth.loginTransactionTtlSeconds;
    const db = this.database.getDb();
    // Opportunistic cleanup keeps the table small without a scheduler.
    await db.delete(loginTransactions).where(lt(loginTransactions.expiresAt, new Date(Date.now() - 3600_000)));
    await db.insert(loginTransactions).values({
      handleHash: sha256(handle),
      payloadEnc: sealJson(this.secret, PURPOSE, payload),
      expiresAt: new Date(Date.now() + ttl * 1000),
    });
    reply.setCookie(this.auth.loginCookieName, handle, {
      path: '/',
      httpOnly: true,
      secure: this.auth.secureCookies,
      // Lax: the provider returns via a top-level GET navigation.
      sameSite: 'lax',
      maxAge: ttl,
    });
  }

  /** Atomically consumes the transaction bound to this browser, if any. */
  async consume(request: FastifyRequest, reply: FastifyReply): Promise<LoginTransactionPayload | null> {
    const handle = request.cookies?.[this.auth.loginCookieName];
    reply.clearCookie(this.auth.loginCookieName, {
      path: '/',
      httpOnly: true,
      secure: this.auth.secureCookies,
      sameSite: 'lax',
    });
    if (typeof handle !== 'string' || !HANDLE_PATTERN.test(handle)) {
      return null;
    }
    const [row] = await this.database
      .getDb()
      .update(loginTransactions)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(loginTransactions.handleHash, sha256(handle)),
          isNull(loginTransactions.consumedAt),
          gt(loginTransactions.expiresAt, new Date()),
        ),
      )
      .returning({ payloadEnc: loginTransactions.payloadEnc });
    if (!row) return null;
    try {
      return openJson<LoginTransactionPayload>(this.secret, PURPOSE, row.payloadEnc);
    } catch {
      return null;
    }
  }
}
