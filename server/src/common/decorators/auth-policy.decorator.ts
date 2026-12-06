import { applyDecorators, SetMetadata } from '@nestjs/common';
import {
  AUTH_POLICY_KEY,
  IS_PUBLIC_KEY,
  WORKSPACE_CAPABILITY_KEY,
} from '../constants/injection-tokens.js';
import type { WorkspaceCapability } from '../../modules/workspaces/capabilities.js';

/**
 * Every route must be classified. The global access guard denies any handler
 * that carries none of these policies.
 */
export type AuthPolicy = 'public' | 'authenticated' | 'workspace';

/** Reachable without a session (health checks, login start, invite preview). */
export const Public = () =>
  applyDecorators(
    SetMetadata(AUTH_POLICY_KEY, 'public' satisfies AuthPolicy),
    SetMetadata(IS_PUBLIC_KEY, true),
  );

/** Requires a valid session; not tied to any workspace. */
export const Authenticated = () =>
  SetMetadata(AUTH_POLICY_KEY, 'authenticated' satisfies AuthPolicy);

/**
 * Requires a valid session, an active membership in the workspace selected by
 * the `:workspaceId` or `:slug` route parameter, and the given capability.
 */
export const RequireWorkspace = (capability: WorkspaceCapability) =>
  applyDecorators(
    SetMetadata(AUTH_POLICY_KEY, 'workspace' satisfies AuthPolicy),
    SetMetadata(WORKSPACE_CAPABILITY_KEY, capability),
  );
