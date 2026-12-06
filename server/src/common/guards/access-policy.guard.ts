import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SessionService } from '../../modules/identity/services/session.service.js';
import type { WorkspaceCapability } from '../../modules/workspaces/capabilities.js';
import {
  SLUG_RE,
  UUID_RE,
  WorkspaceAccessService,
} from '../../modules/workspaces/services/workspace-access.service.js';
import {
  AUTH_POLICY_KEY,
  CSRF_HEADER,
  WORKSPACE_CAPABILITY_KEY,
  WORKSPACE_ID_HEADER,
} from '../constants/injection-tokens.js';
import type { AuthPolicy } from '../decorators/auth-policy.decorator.js';
import { apiError } from '../utils/api-error.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The single global authorization pipeline, in a fixed order:
 *   route policy → session → CSRF (cookie-authenticated mutations) →
 *   canonical workspace → active membership → capability.
 * Handlers without a policy are denied (fail closed).
 */
@Injectable()
export class AccessPolicyGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(WorkspaceAccessService) private readonly workspaceAccess: WorkspaceAccessService,
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  private allowedOrigins(): Set<string> {
    const origins = new Set<string>();
    for (const value of [
      this.configService.get<string>('app.appOrigin'),
      this.configService.get<string>('app.apiPublicOrigin'),
    ]) {
      try {
        if (value) origins.add(new URL(value).origin);
      } catch {
        /* ignore malformed */
      }
    }
    return origins;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();

    const policy = this.reflector.getAllAndOverride<AuthPolicy | undefined>(AUTH_POLICY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!policy) {
      throw apiError(HttpStatus.FORBIDDEN, 'route_unclassified', 'Access denied');
    }

    const token = this.sessions.readToken(request);
    const presentedCookie = this.sessions.hasSessionCookie(request);
    const auth = token ? await this.sessions.resolve(token) : null;
    if (auth) request.authUser = auth;

    // CSRF: any state-changing request that carries the session cookie must
    // come from our origin and echo the per-session token.
    if (presentedCookie && !SAFE_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      const fetchSite = request.headers['sec-fetch-site'];
      if (
        (typeof origin === 'string' && origin !== 'null' && !this.allowedOrigins().has(origin)) ||
        origin === 'null' ||
        fetchSite === 'cross-site'
      ) {
        throw apiError(HttpStatus.FORBIDDEN, 'csrf_origin', 'Cross-site request rejected');
      }
      if (auth && !this.sessions.verifyCsrf(auth.sessionId, request.headers[CSRF_HEADER])) {
        throw apiError(HttpStatus.FORBIDDEN, 'csrf_invalid', 'Missing or invalid CSRF token');
      }
    }

    if (policy === 'public') return true;

    if (!auth) {
      if (presentedCookie) this.sessions.clearCookie(reply);
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        presentedCookie ? 'session_expired' : 'unauthenticated',
        presentedCookie ? 'Your session has expired. Sign in again.' : 'Sign in required',
      );
    }

    if (policy === 'authenticated') return true;

    const capability = this.reflector.getAllAndOverride<WorkspaceCapability | undefined>(
      WORKSPACE_CAPABILITY_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!capability) {
      throw apiError(HttpStatus.FORBIDDEN, 'route_unclassified', 'Access denied');
    }

    const params = (request.params ?? {}) as Record<string, string | undefined>;
    const headerValue = request.headers[WORKSPACE_ID_HEADER];
    const headerId = typeof headerValue === 'string' ? headerValue.trim() : undefined;
    const notFound = () =>
      apiError(HttpStatus.NOT_FOUND, 'workspace_not_found', 'Workspace not found or you no longer have access');

    let selector: { id: string } | { slug: string };
    if (params.workspaceId !== undefined) {
      if (!UUID_RE.test(params.workspaceId)) throw notFound();
      selector = { id: params.workspaceId.toLowerCase() };
    } else if (params.slug !== undefined) {
      if (!SLUG_RE.test(params.slug)) throw notFound();
      selector = { slug: params.slug };
    } else {
      // Workspace routes must name their workspace in the path; the header is
      // only ever a cross-check, never the authority.
      throw apiError(HttpStatus.BAD_REQUEST, 'workspace_required', 'Workspace selector missing');
    }

    const access = await this.workspaceAccess.resolve(auth.userId, selector);
    if (!access) throw notFound();
    if (headerId && headerId.toLowerCase() !== access.workspaceId) {
      throw apiError(HttpStatus.BAD_REQUEST, 'workspace_conflict', 'Conflicting workspace selectors');
    }
    if (!access.capabilities.includes(capability)) {
      throw apiError(HttpStatus.FORBIDDEN, 'capability_denied', 'Your role does not allow this action');
    }
    request.workspaceAccess = access;
    return true;
  }
}
