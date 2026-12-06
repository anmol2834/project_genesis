import '@fastify/cookie';
import type { AuthContext } from '../../modules/identity/auth.types.js';
import type { WorkspaceAccess } from '../../modules/workspaces/workspace.types.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthContext;
    workspaceAccess?: WorkspaceAccess;
  }
}

export interface ApiErrorEnvelope {
  statusCode: number;
  error: string;
  /** Stable machine-readable reason, e.g. `invitation_expired`. */
  code?: string;
  message: string | string[];
  path: string;
  requestId?: string;
  timestamp: string;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}
