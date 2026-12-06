import type { WorkspaceRole } from '../../infrastructure/database/schema/core.schema.js';
import type { WorkspaceCapability } from './capabilities.js';

/** The canonical workspace and membership resolved for one request. */
export interface WorkspaceAccess {
  workspaceId: string;
  slug: string;
  name: string;
  role: WorkspaceRole;
  capabilities: WorkspaceCapability[];
}
