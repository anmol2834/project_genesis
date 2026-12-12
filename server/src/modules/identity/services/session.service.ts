import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { hmac, randomToken, safeEqual, sha256 } from '../../../common/utils/crypto.util.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { sessions } from '../../../infrastructure/database/schema/core.schema.js';
import type { AuthConfig } from '../../../config/auth.config.js';
import type { AuthContext } from '../auth.types.js';
import { UsersService } from './users.service.js';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Write the sliding idle expiry at most this often per session. */
const TOUCH_INTERVAL_MS = 60_000;


export interface CreatedSession {
  token: string;
  sessionId: string;
  remember: boolean;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(UsersService) private readonly users: UsersService,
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

  get cookieName(): string {
    return this.auth.sessionCookieName;
  }

  readToken(request: FastifyRequest): string | null {
    const raw = request.cookies?.[this.cookieName];
    return typeof raw === 'string' && TOKEN_PATTERN.test(raw) ? raw : null;
  }

  hasSessionCookie(request: FastifyRequest): boolean {
    return typeof request.cookies?.[this.cookieName] === 'string';
  }

  private policy(remember: boolean) {
    const auth = this.auth;
    return remember
      ? {
          idle: auth.sessionRememberIdleTtlSeconds,
          absolute: auth.sessionRememberAbsoluteTtlSeconds,
        }
      : { idle: auth.sessionIdleTtlSeconds, absolute: auth.sessionAbsoluteTtlSeconds };
  }

  /**
   * Issues a brand-new session and, when the browser presented one, revokes it
   * in the same transaction (rotation on every login, no fixation).
   */
  async create(
    userId: string,
    remember: boolean,
    previousToken: string | null,
  ): Promise<CreatedSession> {
    const token = randomToken(32);
    const { idle, absolute } = this.policy(remember);
    const now = Date.now();
    const absoluteExpiresAt = new Date(now + absolute * 1000);
    const idleExpiresAt = new Date(Math.min(now + idle * 1000, absoluteExpiresAt.getTime()));

    const db = this.database.getDb();
    const insert = (tx: typeof db) =>
      tx
        .insert(sessions)
        .values({
          tokenHash: sha256(token),
          userId,
          remember,
          idleExpiresAt,
          absoluteExpiresAt,
        })
        .returning({ id: sessions.id })
        .then((rows) => rows[0]);
    // A single INSERT is atomic on its own; the transaction (2 extra round
    // trips) is only needed when an old session is rotated out at the same time.
    const created = previousToken
      ? await db.transaction(async (tx) => {
          await tx
            .update(sessions)
            .set({ revokedAt: new Date(), revokedReason: 'rotated' })
            .where(and(eq(sessions.tokenHash, sha256(previousToken)), isNull(sessions.revokedAt)));
          return insert(tx as unknown as typeof db);
        })
      : await insert(db);

    return {
      token,
      sessionId: created.id,
      remember,
      idleExpiresAt,
      absoluteExpiresAt,
    };
  }

  private isTransientConnectionError(error: unknown): boolean {
    const queue: unknown[] = [error];
    const seen = new Set<unknown>();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
      seen.add(cur);
      const err = cur as { message?: string; code?: string; cause?: unknown };
      const msg = (err.message ?? '').toLowerCase();
      const code = (err.code ?? '').toUpperCase();
      if (
        code === 'ECONNRESET' ||
        code === 'ETIMEDOUT' ||
        code === 'EPIPE' ||
        code === '57P01' ||
        msg.includes('connection terminated') ||
        msg.includes('connection timeout') ||
        msg.includes('socket hang up') ||
        msg.includes('econnreset')
      ) {
        return true;
      }
      if (err.cause) queue.push(err.cause);
    }
    return false;
  }

  /**
   * Resolves the presented handle to the current principal, or null when the
   * session is unknown, revoked or expired. Database failures surface as 503:
   * authentication never falls open.
   */
  async resolve(token: string): Promise<AuthContext | null> {
    const tokenHash = sha256(token);
    const lookupSession = async (now: Date) =>
      this.database
        .getDb()
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.tokenHash, tokenHash),
            isNull(sessions.revokedAt),
            gt(sessions.idleExpiresAt, now),
            gt(sessions.absoluteExpiresAt, now),
          ),
        )
        .limit(1);

    try {
      const now = new Date();
      // Validity is checked against the database on every request (one round
      // trip, no transaction), so revocation and expiry apply immediately.
      // Retry once on a dropped/timed-out idle serverless Postgres socket.
      let rows;
      try {
        rows = await lookupSession(now);
      } catch (firstError) {
        if (!this.isTransientConnectionError(firstError)) throw firstError;
        this.logger.warn(
          { err: firstError instanceof Error ? firstError.message : 'transient_db_error' },
          'Transient session lookup connection drop; retrying once on fresh connection',
        );
        await new Promise((r) => setTimeout(r, 150));
        rows = await lookupSession(new Date());
      }
      const [session] = rows;
      if (!session) return null;

      const user = await this.users.profile(session.userId);
      if (!user) return null;

      let idleExpiresAt = session.idleExpiresAt;
      if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
        const { idle } = this.policy(session.remember);
        idleExpiresAt = new Date(
          Math.min(now.getTime() + idle * 1000, session.absoluteExpiresAt.getTime()),
        );
        await this.database
          .getDb()
          .update(sessions)
          .set({ lastSeenAt: now, idleExpiresAt })
          .where(and(eq(sessions.id, session.id), isNull(sessions.revokedAt)));
      }

      return {
        sessionId: session.id,
        userId: user.id,
        issuer: user.issuer,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName,
        remember: session.remember,
        idleExpiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
      } satisfies AuthContext;
    } catch (error) {
      this.logger.error({ err: error }, 'Session lookup failed');
      throw new ServiceUnavailableException('Session store unavailable');
    }
  }

  /** True while the session still exists, is unrevoked and unexpired. */
  async isActive(sessionId: string): Promise<boolean> {
    const now = new Date();
    const [row] = await this.database
      .getDb()
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          isNull(sessions.revokedAt),
          gt(sessions.idleExpiresAt, now),
          gt(sessions.absoluteExpiresAt, now),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.database
      .getDb()
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  async revokeByToken(token: string, reason: string): Promise<void> {
    await this.database
      .getDb()
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.tokenHash, sha256(token)), isNull(sessions.revokedAt)));
  }

  /** Ends every other live session of a user (e.g. after a password reset). */
  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<void> {
    const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
    if (exceptSessionId) conditions.push(ne(sessions.id, exceptSessionId));
    await this.database
      .getDb()
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(...conditions));
  }

  /** Housekeeping: drop sessions that ended more than a day ago. */
  async purgeExpired(): Promise<void> {
    await this.database
      .getDb()
      .delete(sessions)
      .where(sql`${sessions.absoluteExpiresAt} < now() - interval '1 day'
        OR ${sessions.revokedAt} < now() - interval '1 day'`);
  }

  /** Per-session CSRF token: deterministic, unforgeable without the secret. */
  csrfTokenFor(sessionId: string): string {
    return hmac(this.secret, `csrf:${sessionId}`);
  }

  verifyCsrf(sessionId: string, presented: unknown): boolean {
    return typeof presented === 'string' && safeEqual(presented, this.csrfTokenFor(sessionId));
  }

  setCookie(reply: FastifyReply, session: CreatedSession): void {
    reply.setCookie(this.cookieName, session.token, {
      path: '/',
      httpOnly: true,
      secure: this.auth.secureCookies,
      sameSite: 'lax',
      // "Remember me" = persistent cookie bounded by the absolute lifetime;
      // otherwise a browser-session cookie. The server enforces both anyway.
      ...(session.remember
        ? {
            maxAge: Math.max(
              0,
              Math.floor((session.absoluteExpiresAt.getTime() - Date.now()) / 1000),
            ),
          }
        : {}),
    });
  }

  clearCookie(reply: FastifyReply): void {
    reply.clearCookie(this.cookieName, {
      path: '/',
      httpOnly: true,
      secure: this.auth.secureCookies,
      sameSite: 'lax',
    });
  }
}
