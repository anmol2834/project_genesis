import { Inject, Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { OidcIdentityProfile } from './oidc.service.js';
import { SessionService } from './session.service.js';
import { UsersService } from './users.service.js';

export interface CompleteSignInOptions {
  remember: boolean;
  /** Ends the user's other sessions, e.g. right after a password reset. */
  revokeOtherSessions?: boolean;
}

/**
 * The single place where a verified identity becomes a ProxiPilot session,
 * shared by the redirect (OIDC/Google) and password sign-in paths: upsert the
 * user on (issuer, subject), rotate the session, set the host-only cookie.
 */
@Injectable()
export class SignInService {
  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  async complete(
    request: FastifyRequest,
    reply: FastifyReply,
    profile: OidcIdentityProfile,
    options: CompleteSignInOptions,
  ): Promise<{ userId: string }> {
    const user = await this.users.upsertFromOidc(profile);
    const session = await this.sessions.create(user.id, options.remember, this.sessions.readToken(request));
    if (options.revokeOtherSessions) {
      await this.sessions.revokeAllForUser(user.id, 'password_reset', session.sessionId);
    }
    this.sessions.setCookie(reply, session);
    return { userId: user.id };
  }
}
